"""Shape fitting for collision proxies.

All fitting happens in "S-space": the source's local coordinates multiplied by
its scale, so distances are in metres but the axes are still the source's own
(unrotated) axes. Results are converted back to plain local coordinates so the
proxy can be parented to the source with an identity transform and follow it.

Every fitter returns a list of Part(verts, faces, shape, params), where verts
are local-space tuples and params are metric values recorded for the runtime.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import bpy
import bmesh
import numpy as np


@dataclass
class Part:
    verts: np.ndarray            # (N, 3) local space
    faces: list                  # list of index tuples
    shape: str                   # box | cylinder | capsule | convex | mesh
    params: dict = field(default_factory=dict)


# ── source data ─────────────────────────────────────────────────────────────

def local_coords(obj) -> np.ndarray:
    me = obj.data
    arr = np.empty(len(me.vertices) * 3, dtype=np.float64)
    me.vertices.foreach_get("co", arr)
    return arr.reshape(-1, 3)


def scale_vec(obj) -> np.ndarray:
    s = np.array(obj.scale[:], dtype=np.float64)
    s[np.abs(s) < 1e-9] = 1.0
    return s


def islands(obj) -> list[np.ndarray]:
    """Vertex index arrays, one per connected component (union-find over edges)."""
    me = obj.data
    n = len(me.vertices)
    edges = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get("vertices", edges)
    edges = edges.reshape(-1, 2)
    parent = np.arange(n)

    def find(a):
        root = a
        while parent[root] != root:
            root = parent[root]
        while parent[a] != root:
            parent[a], a = root, parent[a]
        return root

    for a, b in edges:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    roots = np.array([find(i) for i in range(n)])
    order = np.argsort(roots, kind="stable")
    split = np.flatnonzero(np.diff(roots[order])) + 1
    return np.split(order, split)


# ── primitive builders (S-space in, S-space out) ────────────────────────────

BOX_FACES = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]


def box_from_points(pts: np.ndarray, rotate_search: bool, min_thickness: float) -> Part:
    """Box around pts. With rotate_search, the box may rotate about local Z to hug diagonal pieces."""
    best_angle, best_area = 0.0, None
    if rotate_search:
        for deg in range(0, 90, 3):
            a = math.radians(deg)
            c, s = math.cos(a), math.sin(a)
            x = pts[:, 0] * c + pts[:, 1] * s
            y = -pts[:, 0] * s + pts[:, 1] * c
            area = (x.max() - x.min()) * (y.max() - y.min())
            if best_area is None or area < best_area - 1e-9:
                best_angle, best_area = a, area
    c, s = math.cos(best_angle), math.sin(best_angle)
    rx = pts[:, 0] * c + pts[:, 1] * s
    ry = -pts[:, 0] * s + pts[:, 1] * c
    lo = np.array([rx.min(), ry.min(), pts[:, 2].min()])
    hi = np.array([rx.max(), ry.max(), pts[:, 2].max()])
    for i in range(3):
        if hi[i] - lo[i] < min_thickness:
            if i == 2:          # flat floor/plane: keep the top, grow downward
                lo[i] = hi[i] - min_thickness
            else:
                mid = (hi[i] + lo[i]) / 2
                lo[i], hi[i] = mid - min_thickness / 2, mid + min_thickness / 2
    corners_r = np.array([
        [lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]],
        [lo[0], lo[1], hi[2]], [hi[0], lo[1], hi[2]], [hi[0], hi[1], hi[2]], [lo[0], hi[1], hi[2]],
    ])
    corners = np.empty_like(corners_r)
    corners[:, 0] = corners_r[:, 0] * c - corners_r[:, 1] * s
    corners[:, 1] = corners_r[:, 0] * s + corners_r[:, 1] * c
    corners[:, 2] = corners_r[:, 2]
    size = (hi - lo).round(4).tolist()
    return Part(corners, list(BOX_FACES), "box", {"size": size, "yaw_deg": round(math.degrees(best_angle), 1)})


def cylinder_from_points(pts: np.ndarray, segments: int) -> Part:
    cx = (pts[:, 0].min() + pts[:, 0].max()) / 2
    cy = (pts[:, 1].min() + pts[:, 1].max()) / 2
    r = float(np.sqrt((pts[:, 0] - cx) ** 2 + (pts[:, 1] - cy) ** 2).max())
    z0, z1 = float(pts[:, 2].min()), float(pts[:, 2].max())
    verts = []
    for z in (z0, z1):
        for i in range(segments):
            a = 2 * math.pi * i / segments
            verts.append((cx + r * math.cos(a), cy + r * math.sin(a), z))
    n = segments
    faces = [tuple(range(n - 1, -1, -1)), tuple(range(n, 2 * n))]
    faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return Part(np.array(verts), faces, "cylinder", {"radius": round(r, 4), "height": round(z1 - z0, 4)})


def capsule_mesh(a: np.ndarray, b: np.ndarray, r: float, segments: int = 8, rings: int = 3) -> Part:
    axis = b - a
    length = float(np.linalg.norm(axis))
    w = axis / length if length > 1e-9 else np.array([0.0, 0.0, 1.0])
    u = np.cross(w, [1.0, 0.0, 0.0] if abs(w[0]) < 0.9 else [0.0, 1.0, 0.0])
    u /= np.linalg.norm(u)
    v = np.cross(w, u)
    verts = [a - w * r]                                   # bottom pole
    ring_list = []
    # ring elevations: bottom hemisphere (pole excluded, up to the equator at a),
    # then top hemisphere (equator at b, pole excluded)
    elevs = [(-math.pi / 2 + math.pi / 2 * k / rings, a) for k in range(1, rings + 1)]
    elevs += [(math.pi / 2 * k / rings, b) for k in range(0, rings)]
    for phi, base in elevs:
        ring = []
        for i in range(segments):
            t = 2 * math.pi * i / segments
            d = (u * math.cos(t) + v * math.sin(t)) * math.cos(phi) + w * math.sin(phi)
            ring.append(len(verts))
            verts.append(base + d * r)
        ring_list.append(ring)
    top = len(verts)
    verts.append(b + w * r)
    faces = [(0, ring_list[0][(i + 1) % segments], ring_list[0][i]) for i in range(segments)]
    for r0, r1 in zip(ring_list, ring_list[1:]):
        faces += [(r0[i], r0[(i + 1) % segments], r1[(i + 1) % segments], r1[i]) for i in range(segments)]
    last = ring_list[-1]
    faces += [(last[i], last[(i + 1) % segments], top) for i in range(segments)]
    params = {"radius": round(r, 4), "a": np.round(a, 4).tolist(), "b": np.round(b, 4).tolist(),
              "height": round(length + 2 * r, 4)}
    return Part(np.array(verts), faces, "capsule", params)


def convex_hull(pts: np.ndarray, max_faces: int) -> Part:
    def hull(points):
        bm = bmesh.new()
        for p in points:
            bm.verts.new(p)
        bmesh.ops.convex_hull(bm, input=bm.verts)
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.verts.index_update()
        v = np.array([x.co[:] for x in bm.verts])
        f = [tuple(x.index for x in face.verts) for face in bm.faces]
        bm.free()
        return v, f

    v, f = hull(pts)
    if len(f) > max_faces:
        v2, _ = decimate(v, f, max_faces)
        v, f = hull(v2)
    return Part(v, f, "convex", {"faces": len(f)})


def decimate(verts: np.ndarray, faces: list, target_tris: int):
    """Collapse-decimate a mesh to roughly target_tris using a throwaway object."""
    me = bpy.data.meshes.new("_ic_tmp")
    me.from_pydata([tuple(p) for p in verts], [], faces)
    me.update()
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    if tris <= target_tris:
        out = (verts, faces)
        bpy.data.meshes.remove(me)
        return out
    ob = bpy.data.objects.new("_ic_tmp", me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("dec", "DECIMATE")
    mod.ratio = max(0.001, target_tris / tris)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    res = bpy.data.meshes.new_from_object(ev)
    v = np.array([x.co[:] for x in res.vertices])
    f = [tuple(p.vertices) for p in res.polygons]
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(me)
    bpy.data.meshes.remove(res)
    return v, f


# ── fit strategies ──────────────────────────────────────────────────────────

def _faces(obj, idx_map=None):
    out = []
    for p in obj.data.polygons:
        vs = p.vertices
        if idx_map is None:
            out.append(tuple(vs))
        elif all(i in idx_map for i in vs):
            out.append(tuple(idx_map[i] for i in vs))
    return out


def fit(obj, rule: dict) -> list[Part]:
    fit_name = rule.get("fit", "aabb")
    s = scale_vec(obj)
    local = local_coords(obj)
    if len(local) == 0:
        return []
    S = local * s
    parts: list[Part] = []

    if fit_name in ("aabb", "box"):
        parts = [box_from_points(S, rule.get("rotate_search", False), rule.get("min_thickness", 0.1))]

    elif fit_name == "islands_box":
        min_size = rule.get("min_size", 0.15)
        for idx in islands(obj):
            pts = S[idx]
            if (pts.max(0) - pts.min(0)).max() < min_size:
                continue
            parts.append(box_from_points(pts, rule.get("rotate_search", True), rule.get("min_thickness", 0.1)))

    elif fit_name == "cylinder":
        parts = [cylinder_from_points(S, rule.get("segments", 12))]

    elif fit_name == "islands_cylinder":
        # One cylinder per loose part at least min_height tall (merged columns);
        # shorter parts (plinths, caps) get boxes.
        min_h = rule.get("min_height", 1.0)
        for idx in islands(obj):
            pts = S[idx]
            ext = pts.max(0) - pts.min(0)
            if ext.max() < rule.get("min_size", 0.15):
                continue
            if ext[2] >= min_h:
                parts.append(cylinder_from_points(pts, rule.get("segments", 12)))
            else:
                parts.append(box_from_points(pts, False, rule.get("min_thickness", 0.1)))

    elif fit_name == "convex":
        parts = [convex_hull(S, rule.get("max_faces", 64))]

    elif fit_name in ("copy", "decimate"):
        faces = _faces(obj)
        v, f = S, faces
        if fit_name == "decimate":
            v, f = decimate(S, faces, rule.get("target_tris", 4000))
        parts = [Part(np.asarray(v), list(f), "mesh", {})]

    elif fit_name == "trunks":
        parts = _trunks(obj, S, rule)

    else:
        raise ValueError(f"unknown fit '{fit_name}' for {obj.name}")

    for p in parts:
        p.verts = p.verts / s        # back to local space
        p.params["fit"] = fit_name
    return parts


def _trunks(obj, S: np.ndarray, rule: dict) -> list[Part]:
    """Capsules around tree trunks.

    mode "single":  the island with the lowest base is the trunk (one tree per object).
    mode "tallest": the tallest island is the trunk (one tree per object, leaves included).
    mode "rooted":  every tall island starting at the root is a trunk (a clump of trunks).
    mode "tall":   every island at least min_island_height tall is a trunk (a forest mesh).
    """
    mode = rule.get("mode", "single")
    cap_h = rule.get("capsule_height", 6.0)
    r_scale = rule.get("radius_scale", 0.9)
    min_r = rule.get("min_radius", 0.2)
    comps = [S[idx] for idx in islands(obj)]
    if mode == "single":
        comps = [min(comps, key=lambda c: c[:, 2].min())]
    elif mode == "tallest":
        # bark + leaves in one mesh: leaves can hang below the trunk base
        comps = [max(comps, key=lambda c: c[:, 2].max() - c[:, 2].min())]
    elif mode == "rooted":
        # clumps: every part that starts at the root (within root_frac of the height)
        # and is reasonably tall is a trunk; branches start higher up
        z_all = min(c[:, 2].min() for c in comps)
        H = max(c[:, 2].max() for c in comps) - z_all
        tol = rule.get("root_frac", 0.05) * H
        comps = [c for c in comps if c[:, 2].min() <= z_all + tol and np.ptp(c[:, 2]) >= 0.3 * H]
    else:
        if "min_island_frac" in rule:   # scale-independent: parts nearly as tall as the tallest
            h_min = rule["min_island_frac"] * max(np.ptp(c[:, 2]) for c in comps)
        else:
            h_min = rule.get("min_island_height", 15.0)
        comps = [c for c in comps if c[:, 2].max() - c[:, 2].min() >= h_min]

    parts = []
    for c in comps:
        z0 = c[:, 2].min()
        h = min(cap_h, c[:, 2].max() - z0)
        seg = c[c[:, 2] <= z0 + h]
        lo = seg[seg[:, 2] <= z0 + 0.25 * h]
        hi = seg[seg[:, 2] >= z0 + 0.75 * h]
        if len(hi) == 0:    # low-poly trunk: no verts in the top band, use the nearest ones
            hi = c[np.argsort(np.abs(c[:, 2] - (z0 + h)))[:6]]
            seg = np.concatenate([seg, hi])
        if len(lo) == 0 or len(hi) == 0:
            continue
        c0, c1 = lo[:, :2].mean(0), hi[:, :2].mean(0)
        # radius: 75th percentile distance of the slice to the trunk axis
        a2 = np.array([c0[0], c0[1], z0])
        b2 = np.array([c1[0], c1[1], z0 + h])
        ab = b2 - a2
        t = np.clip(((seg - a2) @ ab) / (ab @ ab), 0, 1)
        d = np.linalg.norm(seg - (a2 + np.outer(t, ab)), axis=1)
        r = max(min_r, float(np.percentile(d, 75)) * r_scale)
        r = min(r, h / 2 - 1e-3)
        a = np.array([c0[0], c0[1], z0 + r])
        b = np.array([c1[0], c1[1], z0 + h - r])
        parts.append(capsule_mesh(a, b, r, rule.get("segments", 8)))
    return parts
