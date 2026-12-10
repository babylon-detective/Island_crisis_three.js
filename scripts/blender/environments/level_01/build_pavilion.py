"""Cyberpunk-Islamic Pavilion: a hexagonal domed kiosk on the original footprint.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/build_pavilion.py

Size and height come from ORIG_Pavilion (the hexagonal ring of wall blocks): same
centre, same circumradius, eave at the original 16.5 m. Six octagonal piers carry
pointed arches (open on all sides), an eave with muqarnas, a drum and a ribbed
pointed dome with a gold finial; thin cyan neon at the eave.

Objects: Pavilion_Plinth (floor), Pavilion_Piers (pillars), Pavilion_Arches (walls),
Pavilion_Roof (eave, ceiling, drum, dome), Pavilion_Trim and Pavilion_Neon (no
colliders). The earlier generated `Pavilion` is deleted; ORIG_Pavilion stays hidden.
"""
import importlib
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
import ic_geo  # noqa: E402
importlib.reload(ic_geo)
ic_geo.reload_all()
from ic_colliders import proxy  # noqa: E402
from ic_geo import level, mesh_ops  # noqa: E402
from ic_geo import islamic as isl  # noqa: E402
from ic_geo.islamic import Builder, Frame  # noqa: E402

args = globals().get("ARGS", {})
PIER_R = 0.85
WALL_T = 0.7


def main():
    src = level.source("Pavilion")
    if src is not None and not src.name.startswith(level.ORIG_PREFIX):
        level.retire(src)          # first run: the original becomes ORIG_Pavilion
    src = bpy.data.objects["ORIG_Pavilion"]
    old = bpy.data.objects.get("Pavilion")
    if old is not None:
        uid = old.get("ic_uid")
        if uid:
            for p in [p for p in bpy.data.objects if proxy.is_proxy(p) and p.get("ic_source_uid") == uid]:
                proxy.delete(p)
        bpy.data.objects.remove(old, do_unlink=True)

    M = np.array(src.matrix_world)
    co = np.array([v.co for v in src.data.vertices]) @ M[:3, :3].T + M[:3, 3]
    lo, hi = co.min(0), co.max(0)
    cx, cy = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
    R = (hi[0] - lo[0]) / 2            # hexagon with corners on ±x
    z0, eave = lo[2], hi[2]

    B = {n: Builder() for n in ("Pavilion_Plinth", "Pavilion_Piers", "Pavilion_Arches", "Pavilion_Roof",
                                "Pavilion_Trim", "Pavilion_Neon")}
    trim, neon = B["Pavilion_Trim"], B["Pavilion_Neon"]
    corners = [(cx + R * math.cos(k * math.pi / 3), cy + R * math.sin(k * math.pi / 3)) for k in range(6)]

    # plinth: two stepped hexagons, star inlay on top
    floor_z = z0 + 0.3
    B["Pavilion_Plinth"].plan_prism(isl.ngon(cx, cy, R + 1.9, 6), z0 - 0.5, z0 + 0.0, "Stone_Dark")
    B["Pavilion_Plinth"].plan_prism(isl.ngon(cx, cy, R + 1.2, 6), z0 - 0.05, floor_z, "Stone")
    trim.plan_prism(isl.star(cx, cy, 4.2, 2.6, 8), floor_z, floor_z + 0.02, "Tile_Teal")
    for k in range(8):
        a = k * math.pi / 4 + math.pi / 8
        trim.plan_prism(isl.star(cx + 6.4 * math.cos(a), cy + 6.4 * math.sin(a), 0.9, 0.45, 8),
                        floor_z, floor_z + 0.02, "Tile_Teal")

    # piers
    P = B["Pavilion_Piers"]
    cap0 = 9.0 - 1.2
    for (x, y) in corners:
        P.ngon_prism(x, y, PIER_R + 0.3, floor_z, floor_z + 0.8, 8, "Stone_Dark", math.pi / 8)
        P.ngon_prism(x, y, PIER_R, floor_z + 0.8, z0 + cap0, 8, "Stone", math.pi / 8)
        for i, r in enumerate((PIER_R + 0.12, PIER_R + 0.26, PIER_R + 0.4)):
            P.ngon_prism(x, y, r, z0 + cap0 + 0.4 * i, z0 + cap0 + 0.4 * (i + 1), 8,
                         "Stone_Dark" if i % 2 else "Stone", math.pi / 8)
        P.ngon_prism(x, y, PIER_R + 0.15, z0 + 9.0, eave, 8, "Stone", math.pi / 8)
        trim.ngon_prism(x, y, PIER_R + 0.02, floor_z + 3.2, floor_z + 3.28, 8, "Neon_Cyan", math.pi / 8)

    # arches between the piers
    A = B["Pavilion_Arches"]
    spring = z0 + 9.0
    side = R                            # hexagon side length = circumradius
    w = side - 2 * (PIER_R + 0.15)
    rise = (eave - 0.5) - spring
    k = (rise / w) ** 2 + 0.25          # rise = w * sqrt(k - 1/4) for a two-centred arch
    for i in range(6):
        (xa, ya), (xb, yb) = corners[i], corners[(i + 1) % 6]
        U = Vector((xb - xa, yb - ya, 0)).normalized()
        mid = Vector(((xa + xb) / 2, (ya + yb) / 2, 0))
        N = (mid - Vector((cx, cy, 0))).normalized()
        fr = Frame(Vector((xa, ya, 0)) + N * (WALL_T / 2), U, N, side)
        fr.prism(A, isl.arch_head(w, spring, eave, k, 10, side / 2), 0.0, -WALL_T, "Stone")
        for j, q in enumerate(isl.voussoirs(w, spring, 0.5, k, 10, side / 2)):
            fr.prism(trim, q, 0.0, 0.06, "Stone" if j % 2 else "Stone_Dark")
            fr.prism(trim, [(u, z) for u, z in q], -WALL_T, -WALL_T - 0.06, "Stone" if j % 2 else "Stone_Dark")
        for sx in (side / 2 - w / 2 + 0.1, side / 2 + w / 2 - 0.1):
            fr.prism(trim, isl.star(sx, eave - 1.6, 0.45, 0.22, 8), 0.0, 0.05, "Tile_Teal")
        # eave muqarnas: two tiers of niches along this side
        for t in range(2):
            zt0 = eave + 0.0 + t * 0.45
            proj = 0.2 * (t + 1)
            fr.prism(trim, [(-0.6, zt0 + 0.33), (side + 0.6, zt0 + 0.33), (side + 0.6, zt0 + 0.45), (-0.6, zt0 + 0.45)],
                     0.0, proj, "Stone_Dark")
            s = 0.2 + (0.4 if t % 2 else 0.0)
            while s + 0.8 <= side - 0.2:
                fr.prism(trim, isl.arch_opening(0.65, zt0, zt0 + 0.18, 0.8, 4, s + 0.4), 0.0, proj, "Stone")
                s += 0.8
        fr.prism(neon, [(-0.3, eave - 0.32), (side + 0.3, eave - 0.32), (side + 0.3, eave - 0.27), (-0.3, eave - 0.27)],
                 0.0, 0.04, "Neon_Cyan")

    # roof: eave ring + ceiling slab, drum, dome, finial
    Rf = B["Pavilion_Roof"]
    Rf.plan_prism(isl.ngon(cx, cy, R + 0.9, 6), eave, eave + 0.9, "Stone_Dark")
    drum_r = R * 0.72
    Rf.ngon_prism(cx, cy, drum_r, eave + 0.9, eave + 2.6, 16, "Stone")
    trim.ngon_prism(cx, cy, drum_r + 0.03, eave + 1.4, eave + 2.0, 16, "Tile_Teal")
    Rf.ngon_prism(cx, cy, drum_r + 0.35, eave + 2.6, eave + 2.9, 16, "Stone_Dark")
    dome_h = R * 0.78
    Rf.revolve(isl.pointed_dome_profile(drum_r + 0.1, dome_h, 10), cx, cy, eave + 2.9, 32, "Tile_Teal")
    apex = eave + 2.9 + dome_h
    trim.ngon_prism(cx, cy, 0.3, apex - 0.3, apex + 0.5, 8, "Gold")
    trim.revolve([(0.45, 0), (0.52, 0.25), (0.42, 0.55), (0.0, 0.75)], cx, cy, apex + 0.5, 12, "Gold")
    trim.ngon_prism(cx, cy, 0.07, apex + 1.2, apex + 2.7, 6, "Gold")
    for kk in range(32):
        t0, t1 = 2 * math.pi * kk / 32, 2 * math.pi * (kk + 1) / 32
        rr = drum_r + 0.1
        neon.plan_prism([(cx + r * math.cos(t), cy + r * math.sin(t)) for r, t in
                         ((rr - 0.02, t0), (rr + 0.05, t0), (rr + 0.05, t1), (rr - 0.02, t1))],
                        eave + 2.95, eave + 3.02, "Neon_Cyan")

    # lantern hanging under the dome ceiling (no collider) + its runtime light anchor
    glow = isl.lantern(trim, cx, cy, eave, drop=max(1.4, eave - floor_z - 5.0), size=0.4)

    col = bpy.data.collections["Building"]
    isl.clear_light_anchors("pavilion")
    isl.light_anchor("pavilion", glow, col, color="#ffb46b", intensity=1.0, light_range=10.0)
    for name, b in B.items():
        me = b.build(name)
        level.replace_object(name, me, col)
        print(f"{name:16s} {len(me.polygons):5d} faces {mesh_ops.tri_count(me):6d} tris "
              f"{len(mesh_ops.island_indices(me)):4d} parts")
    print(f"centre ({cx:.2f}, {cy:.2f}), circumradius {R:.2f}, eave {eave:.2f} (kept); "
          f"arches spring {spring:.1f}, apex {spring + w * math.sqrt(k - 0.25):.2f}; dome apex {apex:.1f}")


level.backup("pavilion", args)
main()
level.undo_push("build pavilion")
