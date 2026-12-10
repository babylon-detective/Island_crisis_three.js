"""Merging objects into one mesh and cleaning topology."""
from __future__ import annotations

import bmesh
import bpy
import numpy as np
from mathutils import Matrix


def world_geometry(objs, base: Matrix | None = None):
    """Concatenate objects' geometry, transformed into `base` space (default: world).

    Returns (verts Nx3, faces list, material_index per face, materials list).
    Materials are merged by datablock; empty slots become None.
    """
    inv = (base or Matrix.Identity(4)).inverted()
    verts, faces, mats, mat_list = [], [], [], []
    for o in objs:
        me = o.data
        M = np.array(inv @ o.matrix_world)
        co = np.empty(len(me.vertices) * 3)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
        slot_map = []
        for slot in o.material_slots:
            m = slot.material
            if m not in mat_list:
                mat_list.append(m)
            slot_map.append(mat_list.index(m))
        if not slot_map:
            if None not in mat_list:
                mat_list.append(None)
            slot_map = [mat_list.index(None)]
        off = sum(len(v) for v in verts)
        verts.append(co)
        for p in me.polygons:
            faces.append([off + i for i in p.vertices])
            mats.append(slot_map[min(p.material_index, len(slot_map) - 1)])
    v = np.concatenate(verts) if verts else np.zeros((0, 3))
    return v, faces, mats, mat_list


def build_mesh(name: str, verts, faces, mats, mat_list):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, p)) for p in verts], [], [tuple(f) for f in faces])
    me.validate()
    for m in mat_list:
        me.materials.append(m)
    if len(me.polygons):
        me.polygons.foreach_set("material_index", np.asarray(mats, dtype=np.int32))
    me.update()
    return me


def remove_covered_faces(bm, tol: float = 1e-3) -> int:
    """Delete faces lying flat against an opposite-facing face that fully covers them
    (the hidden faces between two touching boxes)."""
    def key(f):
        n = f.normal
        d = n.dot(f.verts[0].co)
        return (round(abs(n.x), 3), round(abs(n.y), 3), round(abs(n.z), 3), round(abs(d), 2))

    buckets = {}
    for f in bm.faces:
        buckets.setdefault(key(f), []).append(f)
    doomed = set()
    for fs in buckets.values():
        if len(fs) < 2:
            continue
        for f in fs:
            n = f.normal
            ax = int(np.argmax(np.abs([n.x, n.y, n.z])))
            keep = [i for i in range(3) if i != ax]
            pts = np.array([[v.co[i] for i in keep] for v in f.verts])
            for g in fs:
                if g is f or g.normal.dot(n) > -0.99:
                    continue
                q = np.array([[v.co[i] for i in keep] for v in g.verts])
                lo, hi = q.min(0) - tol, q.max(0) + tol
                # boxes: axis-aligned faces, so bounds containment is enough
                if (pts >= lo).all() and (pts <= hi).all():
                    doomed.add(f)
                    break
    bmesh.ops.delete(bm, geom=list(doomed), context="FACES")
    return len(doomed)


def cleanup(me, weld: float | None = 1e-4, quads: bool = True, dissolve_deg: float = 0.0,
            remove_covered: bool = False) -> dict:
    """Weld, optionally drop hidden faces, join triangles into quads, dissolve coplanar
    edges, recalc outward normals. Returns a small report."""
    bm = bmesh.new()
    try:
        bm.from_mesh(me)
        before = (len(bm.verts), len(bm.faces))
        if weld is not None:
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld)
        covered = remove_covered_faces(bm) if remove_covered else 0
        loose = [v for v in bm.verts if not v.link_faces]
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
        if quads:
            bmesh.ops.join_triangles(bm, faces=bm.faces, angle_face_threshold=np.radians(2),
                                     angle_shape_threshold=np.radians(60), cmp_materials=True)
        if dissolve_deg > 0:
            bmesh.ops.dissolve_limit(bm, angle_limit=np.radians(dissolve_deg), use_dissolve_boundaries=False,
                                     verts=bm.verts, edges=bm.edges, delimit={"MATERIAL"})
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        rep = {
            "before": before,
            "after": (len(bm.verts), len(bm.faces)),
            "covered_removed": covered,
            "non_quads": sum(1 for f in bm.faces if len(f.verts) != 4),
            "non_manifold": sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary),
        }
    finally:
        bm.free()
    me.update()
    return rep


def tri_count(me) -> int:
    return sum(len(p.vertices) - 2 for p in me.polygons)


def island_indices(me) -> list[np.ndarray]:
    """Vertex index arrays of loose parts (union-find over edges)."""
    n = len(me.vertices)
    parent = np.arange(n)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    ev = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get("vertices", ev)
    for a, b in ev.reshape(-1, 2):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    roots = np.array([find(i) for i in range(n)])
    return [np.nonzero(roots == r)[0] for r in np.unique(roots)]


def smooth_by_angle(me, angle_deg: float = 40.0):
    """Smooth shading with sharp edges where faces meet at more than angle_deg
    (curved surfaces read round, boxes stay crisp; the glTF exporter honours both)."""
    import math
    bm = bmesh.new()
    try:
        bm.from_mesh(me)
        lim = math.radians(angle_deg)
        for f in bm.faces:
            f.smooth = True
        for e in bm.edges:
            lf = e.link_faces
            e.smooth = len(lf) == 2 and lf[0].normal.angle(lf[1].normal, math.pi) <= lim
        bm.to_mesh(me)
    finally:
        bm.free()
    me.update()
