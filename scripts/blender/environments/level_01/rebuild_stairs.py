"""Rebuild `Stairs` at human scale: a straight flight from the floor-1 door down to the
plaza, with a mid landing, parapets and a support under the landing.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/rebuild_stairs.py
  ... --arg rise=0.19 --arg tread=0.30 --arg width=4.0

Character: 1.8 m tall, capsule radius 0.5, maxStepHeight 0.7 (PlayerController).
Steps: rise ≤ 0.2 m, tread 0.3 m. The riser count is solved so the steps run evenly
from the terrain at the foot up to the top of floor 1 (ORIG_Plane.001 at the door).
Style matches build_tower.py: stone body, teal tile risers, dark coping on the
parapets with a thin cyan neon line under it.

The old Stairs move to HIDDEN as ORIG_Stairs. Re-run generate_terrain.py afterwards so
the ground under the flight is pinned, then sync_colliders.py.
"""
import importlib
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "lib"))
import ic_colliders  # noqa: E402
ic_colliders.reload_all()
import ic_geo  # noqa: E402
importlib.reload(ic_geo)
ic_geo.reload_all()
from ic_geo import level, mesh_ops  # noqa: E402
from ic_geo import islamic as isl  # noqa: E402

args = globals().get("ARGS", {})
RISE = float(args.get("rise", 0.19))
TREAD = float(args.get("tread", 0.30))
WIDTH = float(args.get("width", 4.0))
TOP_LANDING = 1.6       # in front of the door
MID_LANDING = 2.0
THICK = 0.45            # slab thickness under the flights (perpendicular-ish)
RAIL_H, RAIL_T = 0.9, 0.2
FACADE_X = -31.0        # outer face of the east wall / door sill
DIRECTION = 1.0         # the flight descends towards +x


def terrain_z(tree, x, y):
    h = tree.ray_cast(Vector((x, y, 200.0)), Vector((0, 0, -1)))
    return h[0].z if h[0] is not None else 0.0


def main():
    door = level.source("DoorFrame") or bpy.data.objects["Tower_DoorFrames"]
    dpts = np.array([door.matrix_world @ v.co for v in door.data.vertices])
    yc = float((dpts[:, 1].min() + dpts[:, 1].max()) / 2)
    floor = level.source("Plane.001")                         # floor 1 (original measurements)
    top_z = max((floor.matrix_world @ v.co).z for v in floor.data.vertices)
    terr = bpy.data.objects["Terrain"]
    tree = BVHTree.FromPolygons([terr.matrix_world @ v.co for v in terr.data.vertices],
                                [list(p.vertices) for p in terr.data.polygons])
    y0, y1 = yc - WIDTH / 2, yc + WIDTH / 2

    # Solve the riser count against the ground at the foot (the foot moves as n changes).
    foot_x, ground = FACADE_X + 16.0, 0.0
    for _ in range(6):
        ground = min(terrain_z(tree, foot_x, y) for y in (y0, yc, y1))
        n = max(2, round((top_z - ground) / RISE))
        rise = (top_z - ground) / n
        treads = n - 1                          # walkable steps between top landing and ground
        n_a = treads // 2                       # steps above the mid landing
        n_b = treads - n_a - 1                  # the mid landing takes one level
        run = TOP_LANDING + n_a * TREAD + MID_LANDING + n_b * TREAD
        foot_x = FACADE_X + DIRECTION * run

    # Levels from the top: (x_start, x_end, z) for each flat surface, top to bottom.
    levels = []
    x = FACADE_X
    z = top_z
    levels.append((x, x + TOP_LANDING, z))
    x += TOP_LANDING
    for _ in range(n_a):
        z -= rise
        levels.append((x, x + TREAD, z))
        x += TREAD
    z -= rise
    levels.append((x, x + MID_LANDING, z))
    mid = levels[-1]
    x += MID_LANDING
    for _ in range(n_b):
        z -= rise
        levels.append((x, x + TREAD, z))
        x += TREAD
    foot_x = x
    assert abs((z - rise) - ground) < 1e-6, (z - rise, ground)

    # Underside: slab under the landings, sloped slab under the flights.
    slope = rise / TREAD
    t_v = THICK * math.sqrt(1 + slope * slope)

    def nosing(xq):
        """Height of the line through the step nosings (front edges) at xq."""
        for (xs, xe, zl) in levels:
            if xs - 1e-9 <= xq <= xe + 1e-9:
                if (xs, xe, zl) in (levels[0], mid):
                    return zl
                return zl + rise * (xe - xq) / TREAD     # within a flight, linear
        return ground

    def under(xq):
        if xq <= levels[0][1] + 1e-9:
            return top_z - THICK
        if mid[0] - 1e-9 <= xq <= mid[1] + 1e-9:
            return mid[2] - THICK
        return max(nosing(xq) - t_v, ground - 0.15)

    verts, faces, mats = [], [], []
    index = {}
    MATS = ["Stone", "Tile_Teal", "Stone_Dark", "Neon_Cyan"]

    def vid(p):
        key = tuple(round(c, 5) for c in p)
        if key not in index:
            index[key] = len(verts)
            verts.append(key)
        return index[key]

    def quad(a, b, c, d, mat="Stone"):
        faces.append([vid(a), vid(b), vid(c), vid(d)])
        mats.append(MATS.index(mat))

    def solid(p, mat):
        """Closed 8-corner solid (p: 4 bottom-side corners at ya, then the same at yb)."""
        index.clear()
        faces.extend([[vid(p[i]) for i in f] for f in
                      ((0, 1, 2, 3), (5, 4, 7, 6), (4, 0, 3, 7), (1, 5, 6, 2), (3, 2, 6, 7), (4, 5, 1, 0))])
        mats.extend([MATS.index(mat)] * 6)

    xs = [lv[0] for lv in levels] + [foot_x]
    zs = [lv[2] for lv in levels]
    # under the landings and flights we need break points where the underside bends
    for i, (xa, xb, zl) in enumerate(levels):
        quad((xa, y0, zl), (xa, y1, zl), (xb, y1, zl), (xb, y0, zl))                    # tread
        z_next = zs[i + 1] if i + 1 < len(zs) else under(xb)   # last riser runs into the ground
        quad((xb, y0, zl), (xb, y1, zl), (xb, y1, z_next), (xb, y0, z_next), "Tile_Teal")  # riser
        ua, ub = under(xa), under(xb)
        quad((xa, y0, ua), (xb, y0, ub), (xb, y1, ub), (xa, y1, ua))                    # underside
        for y, flip in ((y0, False), (y1, True)):                                        # sides
            ring = [(xa, y, ua), (xb, y, ub), (xb, y, z_next), (xb, y, zl), (xa, y, zl)]
            if abs(z_next - ub) < 1e-6:
                ring.pop(2)
            ids = [vid(p) for p in ring]
            faces.append(ids[::-1] if flip else ids)
            mats.append(0)
    # back face against the facade, and the foot riser down into the ground
    quad((FACADE_X, y0, top_z), (FACADE_X, y0, under(FACADE_X)), (FACADE_X, y1, under(FACADE_X)),
         (FACADE_X, y1, top_z))

    # parapets: one sloped/flat prism per segment, outside the treads
    segs = [(levels[0][0], levels[0][1]), (levels[1][0], mid[0]), (mid[0], mid[1]),
            (mid[1], foot_x)]
    for (xa, xb) in segs:
        if xb - xa < 1e-6:
            continue
        for (ya, yb) in ((y0 - RAIL_T, y0), (y1, y1 + RAIL_T)):
            ta, tb = nosing(xa + 1e-6) + RAIL_H, nosing(xb - 1e-6) + RAIL_H
            if (xa, xb) not in (segs[0], segs[2]):
                ta, tb = nosing(xa) + RAIL_H, max(nosing(xb), ground + rise) + RAIL_H
            ua, ub = under(xa + 1e-6), under(xb - 1e-6)
            # each parapet is its own closed solid (no shared edges)
            solid([(xa, ya, ua), (xb, ya, ub), (xb, ya, tb), (xa, ya, ta),
                   (xa, yb, ua), (xb, yb, ub), (xb, yb, tb), (xa, yb, ta)], "Stone")
            # coping (overhanging cap) and a thin neon line under it on the outside
            # ridged section (not a flat top, so it can't read as a stair tread)
            ca, cb = ya - 0.07, yb + 0.07
            sec = [(ca, 0.0), (cb, 0.0), (cb, 0.06), ((ca + cb) / 2, 0.18), (ca, 0.06)]
            index.clear()
            ea = [vid((xa, y_, ta + dz)) for y_, dz in sec]
            eb = [vid((xb, y_, tb + dz)) for y_, dz in sec]
            faces.append(ea[::-1])
            faces.append(eb)
            for i in range(len(sec)):
                j = (i + 1) % len(sec)
                faces.append([ea[i], ea[j], eb[j], eb[i]])
            mats.extend([MATS.index("Stone_Dark")] * (2 + len(sec)))
            out_y = ya if ya < y0 else yb                  # outer face of this parapet
            na, nb = (out_y - 0.03, out_y) if ya < y0 else (out_y, out_y + 0.03)
            solid([(xa, na, ta - 0.14), (xb, na, tb - 0.14), (xb, na, tb - 0.09), (xa, na, ta - 0.09),
                   (xa, nb, ta - 0.14), (xb, nb, tb - 0.14), (xb, nb, tb - 0.09), (xa, nb, ta - 0.09)], "Neon_Cyan")

    # support block under the mid landing
    sx0, sx1 = mid[0] + 0.4, mid[1] - 0.4
    gz = min(terrain_z(tree, x_, y_) for x_ in (sx0, sx1) for y_ in (y0, y1)) - 0.3
    uz = mid[2] - THICK
    solid([(sx0, y0 + 0.3, gz), (sx1, y0 + 0.3, gz), (sx1, y0 + 0.3, uz), (sx0, y0 + 0.3, uz),
           (sx0, y1 - 0.3, gz), (sx1, y1 - 0.3, gz), (sx1, y1 - 0.3, uz), (sx0, y1 - 0.3, uz)], "Stone_Dark")

    me = mesh_ops.build_mesh("Stairs", np.array(verts), faces, mats, [isl.material(n) for n in MATS])
    rep = mesh_ops.cleanup(me, weld=None, quads=False)
    old = level.source("Stairs")
    if old is not None and not old.name.startswith(level.ORIG_PREFIX):
        level.retire(old)
    level.replace_object("Stairs", me, bpy.data.collections["Building"])

    # report
    tops = sorted({lv[2] for lv in levels})
    rises = np.diff([ground] + tops)
    print(f"Stairs: {n} risers of {rise:.3f} m, treads {TREAD} m, {n_a} + {n_b} steps, "
          f"landings {TOP_LANDING} m (top) and {MID_LANDING} m (mid, z {mid[2]:.2f})")
    print(f"from ground {ground:.2f} at x {foot_x:.1f} to floor 1 top {top_z:.2f} at the door (x {FACADE_X}); "
          f"run {foot_x - FACADE_X:.1f} m, width {WIDTH} m centred on y {yc:.2f}")
    print(f"rise min/max {rises.min():.3f}/{rises.max():.3f}; top level meets floor 1 within "
          f"{abs(levels[0][2] - top_z) * 100:.1f} cm")
    print(f"mesh: {len(me.vertices)} verts, {len(me.polygons)} faces, {mesh_ops.tri_count(me)} tris, "
          f"non-manifold {rep['non_manifold']}")
    # terrain above any tread?
    worst = max(terrain_z(tree, (xa + xb) / 2, y) - zl for (xa, xb, zl) in levels for y in (y0, yc, y1))
    print(f"terrain vs treads: highest terrain {worst:+.2f} m relative to the tread above it")


level.backup("stairs", args)
main()
level.undo_push("rebuild stairs")
