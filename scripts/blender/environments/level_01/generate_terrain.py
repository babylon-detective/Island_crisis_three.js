"""Generate one unified island terrain ("Terrain") from the old terrain blocks.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/generate_terrain.py
  ... --arg seed=7          different hills / coastline wobble
  ... --arg grid=104        inner patch resolution (verts per side, ~3 m spacing)
  ... --arg hills=9         typical height of the new hills (m)
  ... --arg keep_old=1      leave the old blocks visible (default: move them to HIDDEN)

How it works
  1. Rasterise (1 m cells) the old blocks' heights (Landscape, Landscape.001,
     Central Plane) and the footprint of everything standing on the ground.
  2. Fill the gaps between blocks, smooth the seams, add hills/dunes away from
     buildings, then fold everything into a coastline that slopes gently into
     the sea (sea level -2) and keeps going down to the seabed.
  3. Pin the ground under buildings, tiles, trees and rocks so nothing floats or
     pokes through a floor, and keep the river channel below the river plane.
  4. Build an all-quad mesh: a square grid mapped onto a disc (the land), wrapped
     by rings whose edge loops run parallel to the coast (beach, then seabed).

The old blocks stay in the file (moved to HIDDEN, so they are not exported) as the
height reference: re-running regenerates "Terrain" from them. Run sync_colliders.py
afterwards. Does not save the file; a copy is written to level_01.pre-terrain.blend.
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
from ic_colliders import proxy  # noqa: E402

args = globals().get("ARGS", {})

CFG = dict(
    name="Terrain",
    collection="Land Elements",                    # where Terrain lives
    standing=["Land Elements", "Building"],         # what the ground is pinned under
    sources={"Landscape": "sand", "Landscape.001": "sand", "Central Plane": "land"},
    water=["Water_plane", "Landscape_plane"],
    ignore=("COL_", "leaves", "Handle_", "CTRL_", "GD_mesh", "TPL_", "ORIG_"),
    soft=("rock", "tree", "Trees", "Tree_"),   # raise ground to them, never dig around them
    sea_level=-2.0,
    sea_depth=-30.0,
    cell=1.0,
    grid=int(args.get("grid", 104)),
    beach_rings=12,
    sea_rings=18,
    inner_frac=0.80,       # square patch covers 80 % of the coast radius
    land_margin=48.0,      # coast is at least this far from anything on land (hills live here)
    beach_width=26.0,      # inland band that blends down to the waterline
    shore_slope=0.07,      # 7 cm per metre at the waterline
    sea_curve=0.0015,      # extra deepening per m² offshore
    sea_reach=120.0,       # seabed extends this far past the coast
    hills=float(args.get("hills", 9.0)),
    seed=int(args.get("seed", 7)),
)
SQ2 = math.sqrt(2.0)


# ── raster helpers ───────────────────────────────────────────────────────────

def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def distance(mask):
    """Approximate Euclidean distance (cells) to the nearest True cell."""
    D = np.where(mask, 0.0, 1e9)
    for _ in range(2):
        for i in range(1, D.shape[1]):
            p = D[:, i - 1]
            c = np.minimum(p + 1, D[:, i])
            c[1:] = np.minimum(c[1:], p[:-1] + SQ2)
            c[:-1] = np.minimum(c[:-1], p[1:] + SQ2)
            D[:, i] = c
        for i in range(D.shape[1] - 2, -1, -1):
            p = D[:, i + 1]
            c = np.minimum(p + 1, D[:, i])
            c[1:] = np.minimum(c[1:], p[:-1] + SQ2)
            c[:-1] = np.minimum(c[:-1], p[1:] + SQ2)
            D[:, i] = c
        for j in range(1, D.shape[0]):
            p = D[j - 1]
            c = np.minimum(p + 1, D[j])
            c[1:] = np.minimum(c[1:], p[:-1] + SQ2)
            c[:-1] = np.minimum(c[:-1], p[1:] + SQ2)
            D[j] = c
        for j in range(D.shape[0] - 2, -1, -1):
            p = D[j + 1]
            c = np.minimum(p + 1, D[j])
            c[1:] = np.minimum(c[1:], p[:-1] + SQ2)
            c[:-1] = np.minimum(c[:-1], p[1:] + SQ2)
            D[j] = c
    return D


def box_blur(a, r, passes=3):
    for _ in range(passes):
        for axis in (0, 1):
            p = np.pad(a, [(r + 1, r)] * 1 + [(0, 0)] if axis == 0 else [(0, 0), (r + 1, r)], mode="edge")
            c = np.cumsum(p, axis=axis)
            if axis == 0:
                a = (c[2 * r + 1:] - c[:-2 * r - 1]) / (2 * r + 1)
            else:
                a = (c[:, 2 * r + 1:] - c[:, :-2 * r - 1]) / (2 * r + 1)
    return a


def fill(vals, valid, relax=300):
    """Fill invalid cells smoothly from valid ones (push-pull + Laplace relaxation)."""
    def down(v, w):
        H, W = v.shape
        v = np.pad(v, ((0, H % 2), (0, W % 2)))
        w = np.pad(w, ((0, H % 2), (0, W % 2)))
        sv = (v * w).reshape(v.shape[0] // 2, 2, v.shape[1] // 2, 2).sum((1, 3))
        sw = w.reshape(w.shape[0] // 2, 2, w.shape[1] // 2, 2).sum((1, 3))
        return np.where(sw > 0, sv / np.maximum(sw, 1e-9), 0.0), (sw > 0).astype(float)

    levels = [(np.where(valid, vals, 0.0), valid.astype(float))]
    while min(levels[-1][0].shape) > 2:
        levels.append(down(*levels[-1]))
    v, w = levels[-1]
    v = np.where(w > 0, v, (v * w).sum() / max(w.sum(), 1))
    for lv, lw in reversed(levels[:-1]):
        up = np.repeat(np.repeat(v, 2, 0), 2, 1)[:lv.shape[0], :lv.shape[1]]
        up = box_blur(up, 1, 1)
        v = np.where(lw > 0, lv, up)
    hole = ~valid
    for _ in range(relax):
        avg = 0.25 * (np.roll(v, 1, 0) + np.roll(v, -1, 0) + np.roll(v, 1, 1) + np.roll(v, -1, 1))
        v = np.where(hole, avg, v)
    return v


def value_noise(X, Y, wavelength, rng):
    gx, gy = X / wavelength, Y / wavelength
    x0, y0 = np.floor(gx), np.floor(gy)
    ox, oy = int(x0.min()), int(y0.min())
    lat = rng.uniform(-1, 1, (int(y0.max()) - oy + 2, int(x0.max()) - ox + 2))
    ix, iy = (x0 - ox).astype(int), (y0 - oy).astype(int)
    fx, fy = gx - x0, gy - y0
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    a, b = lat[iy, ix], lat[iy, ix + 1]
    c, d = lat[iy + 1, ix], lat[iy + 1, ix + 1]
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy


def fbm(X, Y, wavelength, octaves, rng):
    out, amp, norm = np.zeros_like(X), 1.0, 0.0
    for _ in range(octaves):
        out += amp * value_noise(X, Y, wavelength, rng)
        norm += amp
        amp *= 0.5
        wavelength *= 0.5
    return out / norm


def bilinear(grid, x0, y0, cell, px, py):
    fx = np.clip((px - x0) / cell - 0.5, 0, grid.shape[1] - 1.001)
    fy = np.clip((py - y0) / cell - 0.5, 0, grid.shape[0] - 1.001)
    i, j = fx.astype(int), fy.astype(int)
    tx, ty = fx - i, fy - j
    a, b = grid[j, i], grid[j, i + 1]
    c, d = grid[j + 1, i], grid[j + 1, i + 1]
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty


# ── scene sampling ───────────────────────────────────────────────────────────

def world_bvh(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    V, P = [], []
    for o in objs:
        oe = o.evaluated_get(dg)
        me = oe.to_mesh()
        M = o.matrix_world
        base = len(V)
        V.extend(M @ v.co for v in me.vertices)
        P.extend([base + i for i in p.vertices] for p in me.polygons)
        oe.to_mesh_clear()
    return BVHTree.FromPolygons(V, P) if P else None


def world_bounds(objs):
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    return (min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts),
            max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts))


def main():
    rng = np.random.default_rng(CFG["seed"])
    col = bpy.data.collections[CFG["collection"]]
    src_objs = [bpy.data.objects[n] for n in CFG["sources"]]
    water_objs = [bpy.data.objects[n] for n in CFG["water"] if n in bpy.data.objects]
    skip = set(CFG["sources"]) | set(CFG["water"]) | {CFG["name"]}
    pool = {o for c in CFG["standing"] for o in bpy.data.collections[c].all_objects}
    standing = [o for o in sorted(pool, key=lambda o: o.name)
                if o.type == "MESH" and o.name not in skip and not o.name.startswith(CFG["ignore"])]
    soft = [o for o in standing if o.name.startswith(CFG["soft"])]
    hard = [o for o in standing if not o.name.startswith(CFG["soft"])]

    # Raster domain: features + margin + sea reach.
    fb = world_bounds(src_objs + standing)
    pad = CFG["land_margin"] + CFG["sea_reach"] + 60
    cell = CFG["cell"]
    x0, y0 = math.floor(fb[0] - pad), math.floor(fb[1] - pad)
    W, H = int(math.ceil((fb[3] + pad - x0) / cell)), int(math.ceil((fb[4] + pad - y0) / cell))
    X, Y = np.meshgrid(x0 + (np.arange(W) + 0.5) * cell, y0 + (np.arange(H) + 0.5) * cell)

    # 1. sample heights and footprints inside the feature box
    E = np.full((H, W), np.nan)
    src_kind = np.zeros((H, W), dtype=np.int8)        # 0 none, 1 land, 2 sand
    lo = np.full((H, W), -np.inf)
    hi = np.full((H, W), np.inf)
    fp = np.zeros((H, W), dtype=bool)
    hard_fp = np.zeros((H, W), dtype=bool)
    hard_bot = np.full((H, W), np.inf)
    bvh_src = [(world_bvh([o]), 2 if CFG["sources"][o.name] == "sand" else 1) for o in src_objs]
    bvh_hard, bvh_soft = world_bvh(hard), world_bvh(soft)
    bvh_water = world_bvh(water_objs)
    water_z = {o.name: world_bounds([o])[5] for o in water_objs}
    wz = max(water_z.values()) if water_z else None
    down, up = Vector((0, 0, -1)), Vector((0, 0, 1))
    i0, i1 = int((fb[0] - 2 - x0) / cell), int((fb[3] + 2 - x0) / cell)
    j0, j1 = int((fb[1] - 2 - y0) / cell), int((fb[4] + 2 - y0) / cell)
    river = np.zeros((H, W), dtype=bool)
    for j in range(j0, j1):
        for i in range(i0, i1):
            x, y = float(X[j, i]), float(Y[j, i])
            top = Vector((x, y, 500.0))
            for b, k in bvh_src:
                h = b.ray_cast(top, down)
                if h[0] is not None and not (h[0].z <= E[j, i]):
                    E[j, i], src_kind[j, i] = h[0].z, k
            ground = E[j, i] if not np.isnan(E[j, i]) else 0.0
            limit = min(3.0, ground + 2.0)
            bot = Vector((x, y, -100.0))
            if bvh_hard:
                h = bvh_hard.ray_cast(bot, up)
                if h[0] is not None and h[0].z < limit:
                    lo[j, i], hi[j, i] = h[0].z - 0.30, h[0].z + 0.03
                    fp[j, i] = hard_fp[j, i] = True
                    hard_bot[j, i] = h[0].z
            if bvh_soft:
                h = bvh_soft.ray_cast(bot, up)
                if h[0] is not None and h[0].z < limit + 1.0:
                    lo[j, i] = max(lo[j, i], h[0].z + 0.35)
                    hi[j, i] = max(hi[j, i], lo[j, i])
                    fp[j, i] = True
            if bvh_water and not np.isnan(E[j, i]) and E[j, i] < wz - 0.05:
                if bvh_water.ray_cast(top, down)[0] is not None:
                    river[j, i] = True
                    hi[j, i] = min(hi[j, i], E[j, i])   # keep the channel exactly as it was
    valid = ~np.isnan(E)

    # Hard footprints get a 2 m apron with the same limits, so terrain quads
    # spanning a footprint edge can't poke through a floor.
    dist_hard = distance(hard_fp) * cell
    apron = (dist_hard <= 2.0) & ~hard_fp
    if apron.any():
        lo_f = fill(np.where(hard_fp, lo, 0.0), hard_fp, relax=0)
        hi_f = fill(np.where(hard_fp, hi, 0.0), hard_fp, relax=0)
        lo[apron] = np.maximum(lo[apron], lo_f[apron])
        hi[apron] = np.minimum(hi[apron], np.maximum(hi_f[apron], lo[apron]))
    # The mesh (~3 m spacing) interpolates between vertices, so a limit must hold for
    # the whole neighbourhood a vertex stands for: take the local minimum of hi.
    hard_zone = hard_fp | apron
    hi_min = np.where(hard_zone, hi, np.inf)
    for _ in range(3):
        m = hi_min.copy()
        for ax in (0, 1):
            for s in (1, -1):
                m = np.minimum(m, np.roll(hi_min, s, ax))
        hi_min = m
    grow = np.isfinite(hi_min) & ~hard_zone
    hi = np.where(hard_zone | grow, np.minimum(hi, hi_min), hi)
    lo = np.where(grow, np.minimum(lo, hi), lo)
    pinned = fp | apron | river | grow

    # 2. coastline: star-shaped around the land centroid, ≥ land_margin from everything
    land0 = valid | fp
    dist_land = distance(land0) * cell
    landmask = dist_land <= CFG["land_margin"]
    cx, cy = float(X[land0].mean()), float(Y[land0].mean())
    n_th = 720
    th = np.linspace(-math.pi, math.pi, n_th, endpoint=False)
    rs = np.arange(0, max(W, H) * cell, 0.5)
    r_raw = np.zeros(n_th)
    for k, t in enumerate(th):
        px, py = cx + rs * math.cos(t), cy + rs * math.sin(t)
        ii, jj = ((px - x0) / cell).astype(int), ((py - y0) / cell).astype(int)
        ok = (ii >= 0) & (ii < W) & (jj >= 0) & (jj < H)
        hit = np.zeros_like(rs, dtype=bool)
        hit[ok] = landmask[jj[ok], ii[ok]]
        r_raw[k] = rs[hit].max() if hit.any() else 10.0

    def circ_smooth(a, sigma_deg):
        s = sigma_deg / 360 * n_th
        k = np.arange(-int(3 * s), int(3 * s) + 1)
        w = np.exp(-0.5 * (k / s) ** 2)
        w /= w.sum()
        return sum(wi * np.roll(a, -ki) for ki, wi in zip(k, w))

    env = np.maximum(circ_smooth(r_raw, 8), r_raw)
    env = np.maximum(circ_smooth(env, 5), r_raw)
    wobble = sum(rng.uniform(1.5, 4.0) / (h ** 0.6) * (1 + np.sin(h * th + rng.uniform(0, 2 * math.pi)))
                 for h in range(2, 9))
    r_coast = circ_smooth(env, 3) + wobble
    r_coast = np.maximum(r_coast, r_raw)

    def coast_r(theta):
        f = (theta + math.pi) / (2 * math.pi) * n_th
        i = np.floor(f).astype(int) % n_th
        t = f - np.floor(f)
        return r_coast[i] * (1 - t) + r_coast[(i + 1) % n_th] * t

    RHO = np.hypot(X - cx, Y - cy)
    THETA = np.arctan2(Y - cy, X - cx)
    D = coast_r(THETA) - RHO          # + inland, - offshore (radial distance to coast)

    # 3. interior heights: old blocks, gaps filled, seams smoothed, plus variation
    base = fill(np.where(valid, E, 0.0), valid)
    edge = np.zeros_like(valid)
    for ax in (0, 1):
        for s in (1, -1):
            edge |= (np.roll(valid, s, ax) != valid) | (np.roll(src_kind, s, ax) != src_kind)
    seam_w = 1 - smoothstep(3.0, 12.0, distance(edge) * cell)
    smooth = box_blur(base, 4)
    interior = base + (smooth - base) * seam_w * ~river

    dist_fp = distance(fp | river) * cell
    open_w = smoothstep(4.0, 22.0, distance(valid | fp) * cell)   # new land only
    n = fbm(X, Y, 85.0, 4, rng)
    n /= n.std()
    hills = CFG["hills"] * np.clip(0.45 * n + 0.35, 0, None) ** 1.5
    ridge = 1 - np.abs(fbm(X + 300, Y - 200, 130.0, 3, rng) / 0.5)
    hills += 0.4 * CFG["hills"] * smoothstep(0.55, 1.0, ridge)
    dunes = 0.55 * fbm(X - 77, Y + 31, 22.0, 3, rng)
    interior += dunes * smoothstep(3.0, 14.0, dist_fp)

    # 4. fold into the coast: waterline at D=0, gentle beach, deepening seabed
    sl, depth = CFG["sea_level"], CFG["sea_level"] - CFG["sea_depth"]
    off = np.maximum(-D, 0.0)
    raw = CFG["shore_slope"] * off + CFG["sea_curve"] * off ** 2
    seabed = sl - depth * (1 - np.exp(-raw / depth))
    seabed += 0.6 * fbm(X + 911, Y - 433, 30.0, 2, rng) * smoothstep(8.0, 40.0, off)
    shore = np.where(D >= 0, sl + CFG["shore_slope"] * D, seabed)
    w_in = smoothstep(0.0, CFG["beach_width"], D)
    Z = shore + (interior - shore) * w_in + hills * open_w * smoothstep(6.0, 34.0, D)

    # 5. pin footprints (clamp), and ease the correction out over ~10 m
    corr = np.where(pinned, np.clip(Z, lo, hi) - Z, 0.0)
    corr_f = fill(corr, pinned, relax=150)
    Z = Z + corr_f * (1 - smoothstep(0.0, 10.0, distance(pinned) * cell))
    Z = np.where(pinned, np.clip(Z, lo, hi), Z)

    # ── mesh ────────────────────────────────────────────────────────────────
    N, B, S, fi = CFG["grid"], CFG["beach_rings"], CFG["sea_rings"], CFG["inner_frac"]
    u = np.linspace(-1, 1, N)
    U, V = np.meshgrid(u, u)
    du = U * np.sqrt(1 - V * V / 2)
    dv = V * np.sqrt(1 - U * U / 2)
    rn = np.hypot(du, dv)
    tt = np.arctan2(dv, du)
    rad = rn * fi * coast_r(tt)
    verts = np.stack([cx + rad * np.cos(tt), cy + rad * np.sin(tt)], -1).reshape(-1, 2)
    idx = np.arange(N * N).reshape(N, N)
    faces = [(idx[j, i], idx[j, i + 1], idx[j + 1, i + 1], idx[j + 1, i])
             for j in range(N - 1) for i in range(N - 1)]

    # perimeter of the square, counter-clockwise
    ring = list(idx[0, :]) + list(idx[1:, -1]) + list(idx[-1, -2::-1]) + list(idx[-2:0:-1, 0])
    ring_th = tt.reshape(-1)[ring]
    rc = coast_r(ring_th)
    radii = [fi * rc + (1 - fi) * rc * k / B for k in range(1, B + 1)]
    radii += [rc + CFG["sea_reach"] * (k / S) ** 1.5 for k in range(1, S + 1)]
    prev = np.array(ring)
    out = [verts]
    nxt_id = len(verts)
    n = len(ring)
    for r in radii:
        pts = np.stack([cx + r * np.cos(ring_th), cy + r * np.sin(ring_th)], -1)
        cur = np.arange(nxt_id, nxt_id + n)
        out.append(pts)
        nxt_id += n
        for k in range(n):
            a, b = prev[k], prev[(k + 1) % n]
            faces.append((a, cur[k], cur[(k + 1) % n], b))
        prev = cur
    xy = np.concatenate(out)
    z = bilinear(Z, x0, y0, cell, xy[:, 0], xy[:, 1])

    # Final pass on the mesh itself: wherever a face still rises above the underside
    # of a floor/tile (the mesh is coarser than the footprints), lower its corners.
    jj, ii = np.nonzero(hard_fp)
    for _ in range(4):
        tree = BVHTree.FromPolygons([Vector((a, b, c)) for (a, b), c in zip(xy, z)], faces)
        drop = np.zeros(len(z))
        for j, i in zip(jj, ii):
            h = tree.ray_cast(Vector((float(X[j, i]), float(Y[j, i]), 500.0)), Vector((0, 0, -1)))
            if h[0] is None:
                continue
            excess = h[0].z - (hard_bot[j, i] - 0.03)
            if excess > 0:
                for v in faces[h[2]]:
                    drop[v] = max(drop[v], excess + 0.02)
        if not drop.any():
            break
        z = z - drop

    me = bpy.data.meshes.new(CFG["name"])
    me.from_pydata([(float(a), float(b), float(c)) for (a, b), c in zip(xy, z)], [],
                   [tuple(int(i) for i in f) for f in faces])
    me.validate()
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    up_count = sum(1 for f in bm.faces if f.normal.z > 0)
    if up_count < len(bm.faces) / 2:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()

    # materials: grass inland (outside the old sand blocks), sand on beaches and seabed
    sand_blocks = distance(src_kind == 2) * cell <= 2.0
    for m in ("Land", "Sand"):
        if bpy.data.materials.get(m) is None:
            raise RuntimeError(f"material {m!r} not found")
    me.materials.append(bpy.data.materials["Land"])
    me.materials.append(bpy.data.materials["Sand"])
    cen = np.empty(len(me.polygons) * 3)
    me.polygons.foreach_get("center", cen)
    cen = cen.reshape(-1, 3)
    d_face = bilinear(D, x0, y0, cell, cen[:, 0], cen[:, 1])
    sand_face = bilinear(sand_blocks.astype(float), x0, y0, cell, cen[:, 0], cen[:, 1]) > 0.5
    mat_idx = np.where((d_face > 16.0) & ~sand_face & (cen[:, 2] > CFG["sea_level"] + 0.4), 0, 1)
    me.polygons.foreach_set("material_index", mat_idx.astype(np.int32))
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), dtype=bool))
    uv = me.uv_layers.new(name="UVMap")
    loops_v = np.empty(len(me.loops), dtype=np.int32)
    me.loops.foreach_get("vertex_index", loops_v)
    uv.data.foreach_set("uv", (xy[loops_v] / 10.0).astype(np.float32).ravel())
    me.update()

    # ── object ──────────────────────────────────────────────────────────────
    obj = bpy.data.objects.get(CFG["name"])
    if obj is None:
        obj = bpy.data.objects.new(CFG["name"], me)
        col.objects.link(obj)
    else:
        old = obj.data
        obj.data = me
        if old.users == 0:
            bpy.data.meshes.remove(old)
    obj.matrix_world.identity()
    me.name = CFG["name"]

    if args.get("keep_old", "0") != "1":
        hidden = proxy.collection("HIDDEN")
        for o in src_objs:
            for p in [p for p in bpy.data.objects if proxy.is_proxy(p) and p.get("ic_source_uid") == o.get("ic_uid")]:
                proxy.delete(p)
            proxy.move_to(o, hidden)
            o.hide_set(True)
            o.hide_render = True

    # ── report ──────────────────────────────────────────────────────────────
    land = z > CFG["sea_level"]
    print(f"Terrain: {len(me.vertices)} verts, {len(me.polygons)} quads "
          f"({len(faces) - (N - 1) ** 2} in {len(radii)} coast rings), "
          f"z {z.min():.1f}..{z.max():.1f}, land verts {land.sum()}")
    print(f"coast radius {r_coast.min():.0f}..{r_coast.max():.0f} m around ({cx:.0f}, {cy:.0f}); "
          f"seabed reaches {CFG['sea_reach']:.0f} m offshore")
    # Check the built mesh (not the raster) against floors/tiles and soft objects.
    tree = world_bvh([obj])
    poke, worst = 0, 0.0
    for j, i in zip(*np.nonzero(hard_fp)):
        h = tree.ray_cast(Vector((float(X[j, i]), float(Y[j, i]), 500.0)), Vector((0, 0, -1)))
        if h[0] is not None and h[0].z > hard_bot[j, i] + 0.01:
            poke += 1
            worst = max(worst, h[0].z - hard_bot[j, i])
    print(f"floor/tile cells: {int(hard_fp.sum())}, ground showing through: {poke} (worst {worst:.2f} m)")

if bpy.data.filepath and args.get("backup", "1") != "0":
    bak = Path(bpy.data.filepath).with_suffix(".pre-terrain.blend")
    bpy.ops.wm.save_as_mainfile(filepath=str(bak), copy=True)
    print(f"backup: {bak.name}")
main()
try:
    bpy.ops.ed.undo_push(message="generate terrain")
except RuntimeError:
    pass
