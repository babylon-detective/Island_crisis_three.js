"""Optimised, sway-ready tree templates and two scattered forests of linked instances.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/build_forests.py
  ... --arg seed=11 --arg leafy=18 --arg bare=20      how many NEW trees to scatter
  ... --arg bark_tris=4000 --arg bare_tris=4500 --arg leaf_keep=0.65

Templates (meshes shared by every instance, hidden in HIDDEN):
  TPL_Tree_Leafy   from `tree` + its `leaves`: bark decimated to ~bark_tris, tiny twigs
                   dropped, leaf cards thinned to leaf_keep and enlarged to keep coverage;
                   one mesh, materials Wood + Leaves
  TPL_Tree_Bare    one clump (3 leaning trunks from one root) cut out of `Trees group`,
                   which is 9 copies of it; decimated to ~bare_tris
Both have the origin at the trunk base and a _SWAY attribute (see lib/ic_geo/sway.py).

Instances (linked duplicates → the GLB stores each mesh once):
  Forest_Leafy/Tree_Leafy.###   `tree` and `tree.001` where they were, plus `leafy` new
                                ones scattered around `tree`
  Forest_Bare/Tree_Bare.###     every copy of `Trees group` where it was (transform
                                recovered by matching trunks), plus `bare` new ones around
New trees: 40-100 % of the original size, random yaw, on land, slope < 0.45, clear of
buildings, tiles, stairs, rocks and water, Poisson-spaced by canopy size. Bases are
sunk slightly into the Terrain.

Originals move to HIDDEN as ORIG_<name>. Re-running rebuilds templates and instances
(same seed → same forest). Run sync_colliders.py afterwards.
"""
import importlib
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
import ic_geo  # noqa: E402
importlib.reload(ic_geo)
ic_geo.reload_all()
from ic_colliders import proxy  # noqa: E402
from ic_geo import level, mesh_ops, scatter, sway  # noqa: E402

args = globals().get("ARGS", {})
SEED = int(args.get("seed", 11))
N_LEAFY = int(args.get("leafy", 18))
N_BARE = int(args.get("bare", 20))
BARK_TRIS = int(args.get("bark_tris", 4000))
BARE_TRIS = int(args.get("bare_tris", 4500))
LEAF_KEEP = float(args.get("leaf_keep", 0.65))
SEA = -2.0
MAX_SLOPE = 0.45
SIZE_MIN = 0.4


# ── helpers ──────────────────────────────────────────────────────────────────

def temp_object(me):
    obj = bpy.data.objects.new("__tmp", me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def decimated_copy(me, target_tris: int):
    """New mesh: `me` collapse-decimated to about target_tris (UVs kept)."""
    tris = mesh_ops.tri_count(me)
    obj = temp_object(me)
    try:
        if tris > target_tris:
            mod = obj.modifiers.new("dec", "DECIMATE")
            mod.ratio = target_tris / tris
            mod.use_collapse_triangulate = False
        dg = bpy.context.evaluated_depsgraph_get()
        out = bpy.data.meshes.new_from_object(obj.evaluated_get(dg))
    finally:
        bpy.data.objects.remove(obj, do_unlink=True)
    return out


def drop_islands(me, keep_mask_fn):
    """Delete the loose parts for which keep_mask_fn(vertex_indices) is False."""
    isl = mesh_ops.island_indices(me)
    doomed = set()
    for idx in isl:
        if not keep_mask_fn(idx):
            doomed.update(int(i) for i in idx)
    bm = bmesh.new()
    try:
        bm.from_mesh(me)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[bm.verts[i] for i in doomed], context="VERTS")
        bm.to_mesh(me)
    finally:
        bm.free()
    me.update()
    return len(isl), len(isl) - sum(1 for idx in isl if not keep_mask_fn(idx))


def strip_custom_normals(me):
    for name in ("custom_normal", "sharp_face"):
        if name in me.attributes:
            me.attributes.remove(me.attributes[name])


def coords(me) -> np.ndarray:
    a = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", a)
    return a.reshape(-1, 3)


def trunk_base(co: np.ndarray, idx: np.ndarray) -> np.ndarray:
    pts = co[idx]
    z0 = pts[:, 2].min()
    low = pts[pts[:, 2] <= z0 + 0.03 * (pts[:, 2].max() - z0)]
    return np.array([low[:, 0].mean(), low[:, 1].mean(), z0])


def template_object(name: str, me):
    obj = bpy.data.objects.get(name)
    hidden = proxy.collection("HIDDEN")
    if obj is None:
        obj = bpy.data.objects.new(name, me)
        hidden.objects.link(obj)
    else:
        old = obj.data
        obj.data = me
        if old.users == 0:
            bpy.data.meshes.remove(old)
    obj.matrix_world = Matrix.Identity(4)
    obj.hide_set(True)
    obj.hide_render = True
    return obj


# ── templates ────────────────────────────────────────────────────────────────

def build_leafy(tree, leaves):
    rng = np.random.default_rng(SEED)
    s = tree.scale[0]
    bark = tree.data.copy()
    strip_custom_normals(bark)
    bark.materials.clear()
    bark.materials.append(bpy.data.materials["Wood"])
    bark.polygons.foreach_set("material_index", np.zeros(len(bark.polygons), dtype=np.int32))
    src_tris = mesh_ops.tri_count(bark) + mesh_ops.tri_count(leaves.data)

    # drop twigs smaller than 0.8 m (world) before decimating
    co = coords(bark)
    twig = 0.8 / s
    n_isl, kept = drop_islands(bark, lambda idx: np.ptp(co[idx], axis=0).max() >= twig)
    bm = bmesh.new()
    try:
        bm.from_mesh(bark)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4 / s)
        bm.to_mesh(bark)
    finally:
        bm.free()
    low = decimated_copy(bark, BARK_TRIS)
    bpy.data.meshes.remove(bark)

    # leaf cards in the tree's local space, thinned and enlarged
    lv = leaves.data.copy()
    strip_custom_normals(lv)
    lv.transform(tree.matrix_world.inverted() @ leaves.matrix_world)
    lco = coords(lv)
    cards = mesh_ops.island_indices(lv)
    keep = set(int(i) for i in np.flatnonzero(rng.random(len(cards)) < LEAF_KEEP))
    grow = 1.0 / math.sqrt(LEAF_KEEP)       # same total leaf area
    for k, idx in enumerate(cards):
        c = lco[idx].mean(0)
        lco[idx] = c + (lco[idx] - c) * grow
    lv.vertices.foreach_set("co", lco.ravel())
    keep_v = np.zeros(len(lco), bool)
    for k in keep:
        keep_v[cards[k]] = True
    drop_islands(lv, lambda idx: bool(keep_v[idx[0]]))
    lv.materials.clear()
    lv.materials.append(bpy.data.materials["Wood"])
    lv.materials.append(bpy.data.materials["Leaves"])
    lv.polygons.foreach_set("material_index", np.ones(len(lv.polygons), dtype=np.int32))

    # join bark + leaves (leaves last, so their verts are the tail)
    n_bark = len(low.vertices)
    bm = bmesh.new()
    try:
        bm.from_mesh(low)
        bm.from_mesh(lv)
        out = bpy.data.meshes.new("Tree_Leafy")
        bm.to_mesh(out)
    finally:
        bm.free()
    out.materials.append(bpy.data.materials["Wood"])
    out.materials.append(bpy.data.materials["Leaves"])
    bpy.data.meshes.remove(low)
    bpy.data.meshes.remove(lv)

    # origin at the trunk base (trunk = tallest bark part)
    co = coords(out)
    bark_isl = [i for i in mesh_ops.island_indices(out) if i.max() < n_bark]
    trunk = max(bark_isl, key=lambda i: np.ptp(co[i][:, 2]))
    base = trunk_base(co, trunk)
    out.transform(Matrix.Translation(Vector(-base)))
    out.polygons.foreach_set("use_smooth", np.ones(len(out.polygons), dtype=bool))
    leaf = np.zeros(len(out.vertices), bool)
    leaf[n_bark:] = True
    info = sway.bake(out, leaf, seed=SEED)
    out.update()
    print(f"TPL_Tree_Leafy: {src_tris} → {mesh_ops.tri_count(out)} tris "
          f"(bark parts {n_isl} → {kept}, leaf cards {len(cards)} → {len(keep)} at ×{grow:.2f}), "
          f"sway leaf verts {info['leaf_verts']}")
    return out, base


def build_bare_pieces(group):
    me = group.data
    M = np.array(group.matrix_world)
    co = coords(me) @ M[:3, :3].T + M[:3, 3]
    isl = mesh_ops.island_indices(me)
    sizes = np.array([len(i) for i in isl])
    cent = np.array([co[i].mean(0) for i in isl])
    heights = np.array([np.ptp(co[i][:, 2]) for i in isl])

    counts = np.bincount(sizes)
    repeating = [n for n in range(len(counts)) if counts[n] >= 10]
    trunk_n = max(repeating, key=lambda n: heights[sizes == n].mean())
    trunks = sorted(np.flatnonzero(sizes == trunk_n), key=lambda k: (round(cent[k][0], 1), round(cent[k][1], 1)))
    t0 = trunks[0]
    src = co[isl[t0]]
    xforms = [scatter.similarity(src, co[isl[k]]) for k in trunks]
    base0 = trunk_base(co, isl[t0])
    # A clump has several trunks from one root, so each clump matches once per trunk
    # (rotated about the root). Keep one transform per root position.
    roots, unique = [], []
    for Mi, s_ in xforms:
        r = Mi[:3, :3] @ base0 + Mi[:3, 3]
        if all(np.linalg.norm(r[:2] - q[:2]) > 0.5 for q in roots):
            roots.append(r)
            unique.append((Mi, s_))

    by_size = {}
    for k, n in enumerate(sizes):
        by_size.setdefault(int(n), []).append(k)

    def match(n, p, tol=0.05):
        cands = by_size.get(n, [])
        if not cands:
            return None
        d = np.linalg.norm(cent[cands] - p, axis=1)
        j = int(np.argmin(d))
        return cands[j] if d[j] < tol else None

    # template pieces: every part closer to this clump's root than to any other root
    R = np.array(roots)
    owner = np.argmin(np.linalg.norm(cent[:, None, :2] - R[None, :, :2], axis=2), axis=1)
    pieces = [k for k in range(len(isl)) if owner[k] == 0]
    # coverage: how many islands of the group are explained by template × transforms
    explained = set()
    for Mi, _ in unique:
        for k in pieces:
            p = Mi[:3, :3] @ cent[k] + Mi[:3, 3]
            j = match(int(sizes[k]), p)
            if j is not None:
                explained.add(j)
    keep_v = np.zeros(len(co), bool)
    for k in pieces:
        keep_v[isl[k]] = True
    base = trunk_base(co, isl[t0])

    out = group.data.copy()
    strip_custom_normals(out)
    bm = bmesh.new()
    try:
        bm.from_mesh(out)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep_v[v.index]], context="VERTS")
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(-base)) @ group.matrix_world, verts=bm.verts)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
        bmesh.ops.join_triangles(bm, faces=bm.faces, angle_face_threshold=math.radians(10),
                                 angle_shape_threshold=math.radians(60))
        bm.to_mesh(out)
    finally:
        bm.free()
    low = decimated_copy(out, BARE_TRIS)
    bpy.data.meshes.remove(out)
    out = low
    out.name = "Tree_Bare"
    out.materials.clear()
    out.materials.append(bpy.data.materials["Wood"])
    out.polygons.foreach_set("material_index", np.zeros(len(out.polygons), dtype=np.int32))
    out.polygons.foreach_set("use_smooth", np.ones(len(out.polygons), dtype=bool))
    sway.bake(out, None, seed=SEED + 1, base_stiff=0.18)
    out.update()
    scales = [s for _, s in unique]
    print(f"TPL_Tree_Bare: {len(pieces)} parts, {mesh_ops.tri_count(out)} tris per clump "
          f"(Trees group: {mesh_ops.tri_count(group.data)} tris in {len(isl)} parts = {len(unique)} clumps "
          f"of {len(trunks) // max(len(unique), 1)} trunks); "
          f"template explains {len(explained)}/{len(isl)} parts; copy scales {min(scales):.2f}..{max(scales):.2f}")
    # instance matrices: copy k = S_k ∘ (template placed at base0)
    mats = [Matrix(Mi.tolist()) @ Matrix.Translation(Vector(base)) for Mi, _ in unique]
    return out, mats, float(np.median(scales))


# ── instances ────────────────────────────────────────────────────────────────

def clear_instances(col):
    for o in list(col.objects):
        uid = o.get("ic_uid")
        if uid:
            for p in [p for p in bpy.data.objects if proxy.is_proxy(p) and p.get("ic_source_uid") == uid]:
                proxy.delete(p)
        bpy.data.objects.remove(o, do_unlink=True)


def place(col, name, me, matrix, ground, sink):
    obj = bpy.data.objects.new(name, me)
    col.objects.link(obj)
    obj.matrix_world = matrix
    m = obj.matrix_world.copy()
    g = ground.sample(m.translation.x, m.translation.y)
    if g is not None:
        m.translation.z = g[0] - sink
        obj.matrix_world = m
    return obj


def main():
    rng = np.random.default_rng(SEED)
    land = bpy.data.collections["Land Elements"]
    forest = proxy.collection("Forest", land)
    col_leafy = proxy.collection("Forest_Leafy", forest)
    col_bare = proxy.collection("Forest_Bare", forest)
    clear_instances(col_leafy)
    clear_instances(col_bare)

    trees = [level.source("tree"), level.source("tree.001")]
    leaves = level.source("leaves")
    group = level.source("Trees group")

    leafy_me, leafy_base = build_leafy(trees[0], leaves)
    bare_me, bare_mats, bare_scale = build_bare_pieces(group)
    template_object("TPL_Tree_Leafy", leafy_me)
    template_object("TPL_Tree_Bare", bare_me)

    ground = scatter.Ground(bpy.data.objects["Terrain"])
    block_objs = [o for c in ("Building",) for o in bpy.data.collections[c].all_objects
                  if o.type == "MESH" and not o.name.startswith(("COL_", "CTRL_"))]
    block_objs += [o for o in land.all_objects if o.type == "MESH" and o.name.startswith(("Tiles", "rock", "Water_plane"))]
    blockers = scatter.Blockers(block_objs)

    def canopy(me):
        c = coords(me)
        return float(np.percentile(np.hypot(c[:, 0], c[:, 1]), 98))

    # leafy: originals in place + scattered
    leafy_full = trees[0].scale[0]
    r_leafy = canopy(leafy_me)
    placed = []
    n = 0
    for t in trees:
        n += 1
        m = t.matrix_world @ Matrix.Translation(Vector(leafy_base))
        o = place(col_leafy, f"Tree_Leafy.{n:03d}", leafy_me, m, ground, 0.4)
        placed.append((o.location.x, o.location.y, r_leafy * t.scale[0]))
    leafy_size = lambda u: (SIZE_MIN + (1 - SIZE_MIN) * u) * leafy_full  # noqa: E731

    def accept(x, y, u, clear):
        g = ground.sample(x, y)
        if g is None or g[0] < SEA + 3.0 or g[1] > MAX_SLOPE:
            return None
        if blockers.hit(x, y, clear):
            return None
        return g[0]

    centre = trees[0].matrix_world.translation
    new_leafy = scatter.poisson(rng, (centre.x, centre.y), 12.0, 60.0, N_LEAFY,
                                lambda x, y, u: accept(x, y, u, 4.0 + 0.1 * leafy_size(u)),
                                lambda u: r_leafy * leafy_size(u), 0.5, placed)
    for x, y, z, u in new_leafy:
        n += 1
        s = leafy_size(u)
        m = Matrix.LocRotScale(Vector((x, y, z)), Matrix.Rotation(rng.uniform(0, 2 * math.pi), 3, "Z").to_quaternion(),
                               Vector((s, s, s)))
        place(col_leafy, f"Tree_Leafy.{n:03d}", leafy_me, m, ground, 0.4 * s / leafy_full)

    # bare: every copy in place + scattered around them
    r_bare = canopy(bare_me)
    k = 0
    pts = []
    for m in bare_mats:
        k += 1
        o = place(col_bare, f"Tree_Bare.{k:03d}", bare_me, m, ground, 0.25)
        placed.append((o.location.x, o.location.y, r_bare * o.scale[0]))
        pts.append((o.location.x, o.location.y))
    pts = np.array(pts)
    bc = pts.mean(0)
    reach = float(np.linalg.norm(pts - bc, axis=1).max()) + 25.0
    bare_size = lambda u: (SIZE_MIN + (1 - SIZE_MIN) * u) * bare_scale  # noqa: E731
    new_bare = scatter.poisson(rng, tuple(bc), 0.0, reach, N_BARE,
                               lambda x, y, u: accept(x, y, u, 3.0),
                               lambda u: r_bare * bare_size(u), 0.5, placed)
    for x, y, z, u in new_bare:
        k += 1
        s = bare_size(u)
        m = Matrix.LocRotScale(Vector((x, y, z)), Matrix.Rotation(rng.uniform(0, 2 * math.pi), 3, "Z").to_quaternion(),
                               Vector((s, s, s)))
        place(col_bare, f"Tree_Bare.{k:03d}", bare_me, m, ground, 0.25)

    # retire the originals (after everything was read from them)
    for o in trees + [group]:
        if o is not None and not o.name.startswith(level.ORIG_PREFIX):
            level.retire(o)

    # report
    allp = [(o.location.x, o.location.y) for c in (col_leafy, col_bare) for o in c.objects]
    a = np.array(allp)
    d = np.sqrt(((a[:, None] - a[None]) ** 2).sum(-1)) + np.eye(len(a)) * 1e9
    below = [o.name for c in (col_leafy, col_bare) for o in c.objects if o.location.z < SEA + 0.3]
    print(f"Forest_Leafy: {len(col_leafy.objects)} trees (2 original + {len(new_leafy)} new of {N_LEAFY} asked), "
          f"canopy radius {r_leafy * leafy_full:.1f} m at full size")
    print(f"Forest_Bare:  {len(col_bare.objects)} trees ({len(bare_mats)} original + {len(new_bare)} new of {N_BARE} asked)")
    print(f"closest two trunks {d.min():.1f} m apart; below sea level: {below or 'none'}; "
          f"triangles drawn {sum(mesh_ops.tri_count(o.data) for c in (col_leafy, col_bare) for o in c.objects)}, "
          f"stored {mesh_ops.tri_count(leafy_me) + mesh_ops.tri_count(bare_me)}")


level.backup("forests", args)
main()
level.undo_push("build forests")
