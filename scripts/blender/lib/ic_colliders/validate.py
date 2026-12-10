"""Contract checks run before export. Returns (errors, warnings)."""
from __future__ import annotations

import json

import bpy
import numpy as np

from . import proxy

MAX_MESH_TRIS = 5000
MAX_TOTAL_TRIS = 40000
MAX_STEP = 0.45


def _stair_rises(obj) -> list[float]:
    """Height differences between consecutive tread tops, in world metres."""
    mw = np.array(obj.matrix_world)
    s2 = float(np.prod(np.abs(obj.matrix_world.to_scale())[:2]))
    tops = []
    for p in obj.data.polygons:
        # treads only: flat and at least 0.5 m² (rail/parapet tops are narrow strips)
        if p.normal.z > 0.9 and p.area * s2 >= 0.5:
            z = (mw @ np.array([*p.center, 1.0]))[2]
            tops.append(round(z, 3))
    tops = sorted(set(tops))
    return [b - a for a, b in zip(tops, tops[1:])]


def run(table: dict, allow_review: bool = False):
    errors, warnings = [], []
    cols = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("COL_")]
    total = 0
    hidden = []
    for o in cols:
        if o.name in table.get("legacy_hide", []):
            if o.visible_get():
                errors.append(f"{o.name}: legacy collider is visible and would be exported")
            continue
        if not o.visible_get():
            hidden.append(o.name)
            continue
        tris = proxy.tri_count(o)
        total += tris
        for k in ("ic_kind", "ic_shape"):
            if k not in o.keys():
                errors.append(f"{o.name}: missing {k}")
        dims = o.dimensions
        if min(dims) < 1e-4 and o.get("ic_shape") != "mesh":
            errors.append(f"{o.name}: zero-size {tuple(round(d, 3) for d in dims)}")
        if o.get("ic_shape") in ("mesh", "convex") and tris > MAX_MESH_TRIS:
            errors.append(f"{o.name}: {tris} triangles > {MAX_MESH_TRIS}")
        status = o.get("ic_status")
        if status in ("review", "orphan"):
            (warnings if allow_review else errors).append(f"{o.name}: status {status}")
        if o.get("ic_kind") == "stair":
            big = [r for r in _stair_rises(o) if MAX_STEP < r < 1.5]
            if big:
                warnings.append(f"{o.name}: {len(big)} tread rises > {MAX_STEP} m (max {max(big):.2f})")
        try:
            json.loads(o.get("ic_params", "{}"))
        except ValueError:
            errors.append(f"{o.name}: ic_params is not valid JSON")
    if hidden:
        # A hidden proxy is silently missing from the GLB (use_visible), so it's an error.
        errors.append(f"{len(hidden)} colliders are hidden and would NOT be exported "
                      f"(e.g. {', '.join(hidden[:5])}); un-hide them or their collection")
    if total > MAX_TOTAL_TRIS:
        errors.append(f"total collider triangles {total} > {MAX_TOTAL_TRIS}")
    return errors, warnings, total


def print_result(errors, warnings, total):
    for w in warnings:
        print("WARN ", w)
    for e in errors:
        print("ERROR", e)
    print(f"{'OK' if not errors else 'FAILED'}: {len(errors)} errors, {len(warnings)} warnings, {total} collider triangles")
