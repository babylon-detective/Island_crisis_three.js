"""Cyberpunk-Islamic tower: same footprint and floor heights as the original building,
new architecture, and a spiral stair from the beach floor up to a domed roof kiosk.

  python3 scripts/blender/run.py scripts/blender/environments/level_01/build_tower.py

Measurements are read from the hidden originals (ORIG_Plane.001-.004 floors,
ORIG_Wall* height/thickness, ORIG_GD_mesh.001 roof deck, ORIG_Column* columns,
ORIG_DoorFrame east door, ORIG_Window west window), so the proportions stay exact.

Objects (Building collection; each loose part becomes one collider):
  Tower_Arcade          ground floor: pointed arches on piers (open)
  Tower_Shell_F1..F3    walls per floor: piers, sills, arch heads; east portal on F1
  Tower_Screens         glass in every window (blocks falls)
  Tower_Slabs           floors with a square stairwell, roof deck, stair landings
  Tower_Wellrails       balustrades around the stairwells
  Tower_Columns         4 octagonal columns with muqarnas capitals
  Tower_Cornice         wall-top band up to the roof deck, one part per side
  Tower_Parapet         stepped merlons, one part per side
  Tower_Kiosk           octagonal roof kiosk with 4 arched doors
  Tower_Dome            ribbed pointed dome over the kiosk
  Tower_Stair_F0..F3    spiral stair, one object per storey; Tower_StairCore drum
  Tower_Trim            ornament (ablaq voussoirs, lattice, muqarnas, stars, turrets) — no collider
  Tower_Neon            thin emissive lines — no collider
  Tower_Lanterns        hanging lanterns (F1-F3, roof kiosk) — no collider
  Tower_Thresholds      two stone steps outside every ground-floor arch (slab sits
                        0.45-0.75 m above the terrain; risers here are <= 0.25 m)
  LIGHT_tower_*         Empties with ic_light_* props: the runtime lantern lights
Earlier generated building objects (rebuild_building.py output) are deleted; the
originals stay in HIDDEN. Run generate_terrain.py and sync_colliders.py afterwards.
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
importlib.reload(isl)
from ic_geo.islamic import Builder, Frame  # noqa: E402

args = globals().get("ARGS", {})

OLD_GENERATED = ["Tower_Walls_F1", "Tower_Walls_F2", "Tower_Walls_F3", "Tower_Floors", "Tower_Columns",
                 "Tower_Windows", "Tower_DoorFrames", "GD_mesh.001"]
CORNER = 1.8          # solid corner zone on every facade
WIN_W = 3.6           # standard window width
STAIR_R_IN, STAIR_R_OUT = 2.5, 4.5
WELL = 4.9            # half-size of the square stairwell
RISE, GOING = 0.19, 0.30
LANDING_HALF = 1.3
KIOSK_RI, KIOSK_T, KIOSK_H = 7.8, 0.5, 5.0
DOOR_W = 2.4


def bounds(obj):
    M = np.array(obj.matrix_world)
    co = np.array([v.co for v in obj.data.vertices]) @ M[:3, :3].T + M[:3, 3]
    return co.min(0), co.max(0)


def measure():
    m = {}
    lo, hi = bounds(level.source("Plane.001"))
    m["x0"], m["y0"], m["x1"], m["y1"] = lo[0], lo[1], hi[0], hi[1]
    m["cx"], m["cy"] = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
    m["slabs"] = []
    for n in ("Plane.001", "Plane.002", "Plane.003"):
        lo, hi = bounds(level.source(n))
        m["slabs"].append((lo[2], hi[2]))
    lo, hi = bounds(level.source("Plane.004"))
    m["ground"] = (lo, hi)
    walls = [o for o in bpy.data.objects if o.name.startswith("ORIG_Wall") and o.type == "MESH"]
    m["wall_top"] = max(bounds(o)[1][2] for o in walls)
    m["wall_t"] = float(np.median([min((bounds(o)[1] - bounds(o)[0])[:2]) for o in walls]))
    lo, hi = bounds(level.source("GD_mesh.001"))
    m["deck"] = (lo, hi)
    m["columns"] = []
    for n in ("Column", "Column.001", "Column.002", "Column.003"):
        lo, hi = bounds(level.source(n))
        m["columns"].append(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2))
    lo, hi = bounds(level.source("DoorFrame"))
    m["door"] = (lo, hi)
    lo, hi = bounds(level.source("Window"))
    m["window"] = (lo, hi)
    return m


def frames(m):
    x0, y0, x1, y1 = m["x0"], m["y0"], m["x1"], m["y1"]
    L = x1 - x0
    return {
        "S": Frame(Vector((x0, y0, 0)), Vector((1, 0, 0)), Vector((0, -1, 0)), L),
        "E": Frame(Vector((x1, y0, 0)), Vector((0, 1, 0)), Vector((1, 0, 0)), y1 - y0),
        "N": Frame(Vector((x1, y1, 0)), Vector((-1, 0, 0)), Vector((0, 1, 0)), L),
        "W": Frame(Vector((x0, y1, 0)), Vector((0, -1, 0)), Vector((-1, 0, 0)), y1 - y0),
    }


def span(side, L, inset):
    """Solid range along a facade; E/W stop short of the corners S/N already cover."""
    return (inset, L - inset) if side in ("E", "W") else (0.0, L)


def bay_centres(L):
    w = (L - 2 * CORNER) / 3
    return [CORNER + w * (i + 0.5) for i in range(3)], w


def solid_intervals(lo, hi, openings):
    cuts = sorted((c - w / 2, c + w / 2) for c, w in openings)
    out, s = [], lo
    for a, b in cuts:
        if a > s + 1e-6:
            out.append((s, a))
        s = max(s, b)
    if hi > s + 1e-6:
        out.append((s, hi))
    return out


def build(m):
    B = {n: Builder() for n in ("Tower_Arcade", "Tower_Shell_F1", "Tower_Shell_F2", "Tower_Shell_F3",
                                "Tower_Screens", "Tower_Slabs", "Tower_Wellrails", "Tower_Columns",
                                "Tower_Cornice", "Tower_Parapet", "Tower_Kiosk", "Tower_Dome",
                                "Tower_Stair_F0", "Tower_Stair_F1", "Tower_Stair_F2", "Tower_Stair_F3",
                                "Tower_StairCore", "Tower_Trim", "Tower_Neon", "Tower_Lanterns",
                                "Tower_Thresholds")}
    trim, neon = B["Tower_Trim"], B["Tower_Neon"]
    T = m["wall_t"]
    F = frames(m)
    cx, cy = m["cx"], m["cy"]
    g_lo, g_hi = m["ground"]
    ground_top = g_hi[2]
    (s1b, s1t), (s2b, s2t), (s3b, s3t) = m["slabs"]
    d_lo, d_hi = m["deck"]
    deck_top = d_hi[2]
    wall_top = m["wall_top"]
    storeys = [("Tower_Arcade", ground_top, s1b), ("Tower_Shell_F1", s1t, s2b),
               ("Tower_Shell_F2", s2t, s3b), ("Tower_Shell_F3", s3t, wall_top)]
    door_lo, door_hi = m["door"]
    win_lo, win_hi = m["window"]

    # ── facades ──────────────────────────────────────────────────────────────
    for side, fr in F.items():
        L = fr.length
        centres, bay = bay_centres(L)
        lo, hi = span(side, L, T)
        for si, (obj, zb, zt) in enumerate(storeys):
            b = B[obj]
            ops = []
            for bi, c in enumerate(centres):
                if si == 0:
                    w, k = bay - 1.2, 0.56
                    apex = zt - 0.35
                    ops.append(dict(c=c, w=w, k=k, sill=zb, spring=apex - isl.arch_rise(w, k), kind="arcade"))
                elif si == 1 and side == "E" and bi == 1:
                    w, k = door_hi[1] - door_lo[1], 0.8
                    c = (door_lo[1] + door_hi[1]) / 2 - m["y0"]
                    ops.append(dict(c=c, w=w, k=k, sill=zb, spring=door_hi[2] - isl.arch_rise(w, k), kind="portal"))
                elif si == 1 and side == "W" and bi == 1:
                    w, k = win_hi[1] - win_lo[1], 0.62
                    c = m["y1"] - (win_lo[1] + win_hi[1]) / 2
                    ops.append(dict(c=c, w=w, k=k, sill=max(win_lo[2], zb + 0.1),
                                    spring=win_hi[2] - isl.arch_rise(w, k), kind="feature"))
                else:
                    w, k = WIN_W, 0.8
                    apex = zt - 2.0
                    ops.append(dict(c=c, w=w, k=k, sill=zb + 1.1, spring=apex - isl.arch_rise(w, k), kind="window"))
            for a, e in solid_intervals(lo, hi, [(o["c"], o["w"]) for o in ops]):
                fr.prism(b, [(a, zb), (e, zb), (e, zt), (a, zt)], 0.0, -T, "Stone")
            for o in ops:
                c, w, k, sill, spring = o["c"], o["w"], o["k"], o["sill"], o["spring"]
                apex = spring + isl.arch_rise(w, k)
                if sill > zb + 1e-3:
                    fr.prism(b, [(c - w / 2, zb), (c + w / 2, zb), (c + w / 2, sill), (c - w / 2, sill)], 0.0, -T, "Stone")
                fr.prism(b, isl.arch_head(w, spring, zt, k, 10, c), 0.0, -T, "Stone")
                # ablaq voussoirs (alternating stone)
                vw = 0.45 if o["kind"] in ("arcade", "portal", "feature") else 0.3
                for i, q in enumerate(isl.voussoirs(w, spring, vw, k, 10, c)):
                    fr.prism(trim, q, 0.0, 0.06, "Stone" if i % 2 else "Stone_Dark")
                if o["kind"] == "arcade":
                    continue
                if o["kind"] != "portal":
                    # glass (collider) mid-wall, lattice in front, tiled tympanum
                    fr.prism(B["Tower_Screens"], isl.arch_opening(w, sill, spring, k, 10, c), -T * 0.6, -T * 0.6 + 0.04, "Glass")
                    for bar in isl.lattice_bars(c - w / 2, c + w / 2, sill, spring, 0.55 if w < 5 else 0.7, 0.07):
                        fr.prism(trim, bar, -0.16, -0.08, "Metal_Dark")
                    tym = [(c - w / 2, spring)] + isl.arch_curve(w, spring, k, 10, c)[1:]
                    fr.prism(trim, tym, -0.24, -0.18, "Tile_Teal")
                    if o["kind"] == "feature":
                        fr.prism(neon, isl.star(c, spring + (apex - spring) * 0.42, 0.9, 0.45, 8),
                                 -0.18, -0.15, "Neon_Cyan")
                    else:
                        fr.prism(trim, isl.star(c, spring + (apex - spring) * 0.4, 0.35, 0.17, 8),
                                 -0.18, -0.14, "Gold")
                # alfiz: rectangular frame around the arch
                fx0, fx1 = c - w / 2 - vw - 0.35, c + w / 2 + vw + 0.35
                fz0, fz1 = sill - 0.15, min(apex + vw + 0.5, zt - 0.1)
                for poly in ([(fx0, fz0), (fx0 + 0.18, fz0), (fx0 + 0.18, fz1), (fx0, fz1)],
                             [(fx1 - 0.18, fz0), (fx1, fz0), (fx1, fz1), (fx1 - 0.18, fz1)],
                             [(fx0, fz1 - 0.18), (fx1, fz1 - 0.18), (fx1, fz1), (fx0, fz1)]):
                    fr.prism(trim, poly, 0.0, 0.1, "Stone_Dark")
                for sx in (c - w / 2 - vw * 0.2 - 0.6, c + w / 2 + vw * 0.2 + 0.6):
                    if apex - 0.6 < fz1 - 0.5:
                        fr.prism(trim, isl.star(sx, apex - 0.3, 0.32, 0.16, 8), 0.0, 0.05, "Tile_Teal")
                if o["kind"] == "portal":
                    fr.prism(neon, isl.arch_band(w, spring, 0.1, k, 10, c, legs_to=sill), 0.07, 0.1, "Neon_Cyan")
                    # pishtaq: projecting frame around the portal
                    px0, px1, pz1 = c - w / 2 - 1.1, c + w / 2 + 1.1, min(apex + 1.4, zt - 0.05)
                    for poly in ([(px0, sill), (px0 + 0.5, sill), (px0 + 0.5, pz1), (px0, pz1)],
                                 [(px1 - 0.5, sill), (px1, sill), (px1, pz1), (px1 - 0.5, pz1)],
                                 [(px0, pz1 - 0.6), (px1, pz1 - 0.6), (px1, pz1), (px0, pz1)]):
                        fr.prism(trim, poly, 0.0, 0.35, "Stone_Dark")
            # thresholds: two steps down from the floor slab to the terrain in front
            # of each arch (the outdoor stair covers the middle east arch: skip it)
            if si == 0:
                for bi, o in enumerate(ops):
                    if side == "E" and bi == 1:
                        continue
                    c, w = o["c"], o["w"]
                    for k_, (d0, d1, drop) in enumerate(((0.0, 0.8, 0.22), (0.8, 1.6, 0.44))):
                        half = w / 2 - 0.1 + 0.15 * k_          # lower step a little wider
                        fr.prism(B["Tower_Thresholds"],
                                 [(c - half, zb - 1.5), (c + half, zb - 1.5), (c + half, zb - drop), (c - half, zb - drop)],
                                 d0, d1, "Stone_Dark")
            # arcade spandrel stars between arches
            if si == 0:
                for a_, b_ in zip(ops, ops[1:]):
                    sx = (a_["c"] + a_["w"] / 2 + b_["c"] - b_["w"] / 2) / 2
                    fr.prism(trim, isl.star(sx, a_["spring"] + 2.3, 0.4, 0.2, 8), 0.0, 0.05, "Tile_Teal")
        # neon string course at each slab, teal frieze under the cornice
        for (zb_, zt_) in m["slabs"]:
            zm = (zb_ + zt_) / 2
            fr.prism(neon, [(lo, zm - 0.035), (hi, zm - 0.035), (hi, zm + 0.035), (lo, zm + 0.035)], 0.0, 0.03, "Neon_Cyan")
        fr.prism(trim, [(lo, wall_top - 1.1), (hi, wall_top - 1.1), (hi, wall_top - 0.25), (lo, wall_top - 0.25)],
                 0.0, 0.05, "Tile_Teal")

    # ── corner turrets ───────────────────────────────────────────────────────
    for x in (m["x0"], m["x1"]):
        for y in (m["y0"], m["y1"]):
            trim.ngon_prism(x, y, 0.75, ground_top, deck_top + 1.6, 8, "Stone", math.pi / 8)
            for zr in (s1t, s2t, s3t):
                trim.ngon_prism(x, y, 0.85, zr - 0.5, zr - 0.2, 8, "Stone_Dark", math.pi / 8)
            trim.revolve(isl.pointed_dome_profile(0.75, 1.3, 5), x, y, deck_top + 1.6, 8, "Gold")

    # ── slabs, stairwell, landings ───────────────────────────────────────────
    S = B["Tower_Slabs"]
    S.box(g_lo, g_hi, "Stone_Dark")

    def holed_slab(x0, y0, x1, y1, z0, z1):
        S.box((x0, y0, z0), (x1, cy - WELL, z1), "Stone_Dark")
        S.box((x0, cy + WELL, z0), (x1, y1, z1), "Stone_Dark")
        S.box((x0, cy - WELL, z0), (cx - WELL, cy + WELL, z1), "Stone_Dark")
        S.box((cx + WELL, cy - WELL, z0), (x1, cy + WELL, z1), "Stone_Dark")

    for zb_, zt_ in m["slabs"]:
        holed_slab(m["x0"], m["y0"], m["x1"], m["y1"], zb_, zt_)
    holed_slab(d_lo[0], d_lo[1], d_hi[0], d_hi[1], d_lo[2], d_hi[2])

    # ── spiral stair ─────────────────────────────────────────────────────────
    tops = [ground_top, s1t, s2t, s3t, deck_top]
    r_walk = (STAIR_R_IN + STAIR_R_OUT) / 2
    d_nom = GOING / r_walk
    L_ang = 2 * math.asin(LANDING_HALF / STAIR_R_OUT)
    a = 0.0
    stair_report, arrivals = [], []
    for s in range(4):
        h = tops[s + 1] - tops[s]
        n = max(2, round(h / RISE))
        rise = h / n
        treads = n - 1
        # land facing a cardinal direction, with the tread angle closest to nominal
        k_nom = (a + treads * d_nom + L_ang / 2) / (math.pi / 2)
        best = None
        for k in (math.floor(k_nom), math.ceil(k_nom)):
            d_k = (k * math.pi / 2 - L_ang / 2 - a) / treads
            if d_nom * 0.85 <= d_k <= d_nom * 1.25 and (best is None or abs(d_k - d_nom) < abs(best[1] - d_nom)):
                best = (k * math.pi / 2, d_k)
        assert best is not None, f"storey {s}: no cardinal landing within tread limits"
        phi, d = best
        st = B[f"Tower_Stair_F{s}"]
        for i in range(treads):
            t0, t1 = a + i * d, a + (i + 1) * d
            zt_ = tops[s] + (i + 1) * rise
            zb_ = zt_ - rise - 0.35
            r_in = STAIR_R_IN - 0.15        # tuck the inner end into the drum
            quad = [(cx + r * math.cos(t), cy + r * math.sin(t))
                    for r, t in ((r_in, t0), (STAIR_R_OUT, t0), (STAIR_R_OUT, t1), (r_in, t1))]
            st.plan_prism(quad, zb_, zt_, "Stone")
            rail = [(cx + r * math.cos(t), cy + r * math.sin(t))
                    for r, t in ((STAIR_R_OUT - 0.15, t0), (STAIR_R_OUT, t0), (STAIR_R_OUT, t1), (STAIR_R_OUT - 0.15, t1))]
            st.plan_prism(rail, zt_ - 0.2, zt_ + 0.9, "Metal_Dark")
            if i % 6 == 0:
                trim.plan_prism([(cx + r * math.cos(t), cy + r * math.sin(t)) for r, t in
                                 ((STAIR_R_OUT - 0.16, t0), (STAIR_R_OUT + 0.01, t0), (STAIR_R_OUT + 0.01, t1),
                                  (STAIR_R_OUT - 0.16, t1))], zt_ + 0.9, zt_ + 0.94, "Neon_Cyan")
        # arrival landing: axis-aligned plate from the drum to the stairwell edge
        dx, dy = round(math.cos(phi)), round(math.sin(phi))
        z1 = tops[s + 1]
        r0, r1 = STAIR_R_IN, WELL
        if dx:
            xa, xb = sorted((cx + dx * r0, cx + dx * r1))
            S.box((xa, cy - LANDING_HALF, z1 - 0.4), (xb, cy + LANDING_HALF, z1), "Stone_Dark")
        else:
            ya, yb = sorted((cy + dy * r0, cy + dy * r1))
            S.box((cx - LANDING_HALF, ya, z1 - 0.4), (cx + LANDING_HALF, yb, z1), "Stone_Dark")
        arrivals.append((dx, dy, z1))
        stair_report.append(f"storey {s}: {tops[s]:.2f} → {z1:.2f}  {n} risers of {rise:.3f} m, "
                            f"{math.degrees(d):.2f}°/tread (going {d * r_walk:.3f} m on the walking line), "
                            f"{math.degrees(treads * d + L_ang) / 360:.2f} turns, lands facing "
                            f"{ {(1,0):'E',(0,1):'N',(-1,0):'W',(0,-1):'S'}[(dx, dy)] }; "
                            f"headroom one turn up {2 * math.pi / d * rise:.1f} m")
        a = phi + L_ang / 2

    kiosk_top = deck_top + KIOSK_H
    B["Tower_StairCore"].ngon_prism(cx, cy, STAIR_R_IN, ground_top, kiosk_top, 16, "Stone")
    for zr in tops[1:]:
        trim.ngon_prism(cx, cy, STAIR_R_IN + 0.05, zr + 2.0, zr + 2.4, 16, "Tile_Teal")

    # ── stairwell balustrades (gap where each landing meets the floor) ───────
    R = B["Tower_Wellrails"]
    e = WELL + 0.05
    for (dx, dy, z1) in arrivals:
        sides = {"S": ((cx - e - 0.2, cy - e - 0.2), (cx + e + 0.2, cy - e)),
                 "N": ((cx - e - 0.2, cy + e), (cx + e + 0.2, cy + e + 0.2)),
                 "W": ((cx - e - 0.2, cy - e), (cx - e, cy + e)),
                 "E": ((cx + e, cy - e), (cx + e + 0.2, cy + e))}
        gap = {(1, 0): "E", (-1, 0): "W", (0, 1): "N", (0, -1): "S"}[(dx, dy)]
        for name, (p0, p1) in sides.items():
            if name != gap:
                R.box((p0[0], p0[1], z1), (p1[0], p1[1], z1 + 1.0), "Stone")
                trim.box((p0[0] - 0.03, p0[1] - 0.03, z1 + 1.0), (p1[0] + 0.03, p1[1] + 0.03, z1 + 1.08), "Tile_Teal")
                continue
            g = LANDING_HALF + 0.1
            if name in ("E", "W"):
                R.box((p0[0], p0[1], z1), (p1[0], cy - g, z1 + 1.0), "Stone")
                R.box((p0[0], cy + g, z1), (p1[0], p1[1], z1 + 1.0), "Stone")
            else:
                R.box((p0[0], p0[1], z1), (cx - g, p1[1], z1 + 1.0), "Stone")
                R.box((cx + g, p0[1], z1), (p1[0], p1[1], z1 + 1.0), "Stone")

    # ── columns ──────────────────────────────────────────────────────────────
    C = B["Tower_Columns"]
    for (x, y) in m["columns"]:
        C.box((x - 0.75, y - 0.75, ground_top), (x + 0.75, y + 0.75, ground_top + 0.7), "Stone_Dark")
        cap0 = s1b - 1.5
        C.ngon_prism(x, y, 0.5, ground_top + 0.7, cap0, 8, "Stone", math.pi / 8)
        for i, r in enumerate((0.62, 0.78, 0.94)):
            C.ngon_prism(x, y, r, cap0 + 0.3 * i, cap0 + 0.3 * (i + 1), 8, "Stone_Dark" if i % 2 else "Stone", math.pi / 8)
        C.box((x - 1.0, y - 1.0, cap0 + 0.9), (x + 1.0, y + 1.0, s1b), "Stone_Dark")
        trim.ngon_prism(x, y, 0.52, ground_top + 3.0, ground_top + 3.08, 8, "Neon_Cyan", math.pi / 8)

    # ── cornice (wall top → roof deck), muqarnas, parapet ────────────────────
    # the deck is not centred on the footprint: the cornice is as deep as each side's inset
    inset = {"S": d_lo[1] - m["y0"], "N": m["y1"] - d_hi[1], "W": d_lo[0] - m["x0"], "E": m["x1"] - d_hi[0]}
    ends = {"S": (0.0, 0.0), "N": (0.0, 0.0), "E": (inset["S"], inset["N"]), "W": (inset["N"], inset["S"])}
    for side, fr in F.items():
        L = fr.length
        lo, hi = ends[side][0], L - ends[side][1]
        fr.prism(B["Tower_Cornice"], [(lo, wall_top), (hi, wall_top), (hi, deck_top), (lo, deck_top)],
                 0.0, -inset[side], "Stone")
        lo2, hi2 = span(side, L, 0.5)
        fr.prism(B["Tower_Parapet"], [(s + lo2, z + deck_top) for s, z in isl.merlons(hi2 - lo2, 0.5)], 0.0, -0.5, "Stone")
        # muqarnas: three corbelled tiers of small pointed niches
        tier_h = (d_lo[2] - wall_top) / 3
        for t in range(3):
            z0 = wall_top + t * tier_h
            proj = 0.15 * (t + 1)
            fr.prism(trim, [(0, z0 + tier_h * 0.78), (L, z0 + tier_h * 0.78), (L, z0 + tier_h), (0, z0 + tier_h)],
                     0.0, proj, "Stone_Dark" if t % 2 else "Stone")
            nw = 0.9
            s = 0.05 + (nw / 2 if t % 2 else 0.0)
            while s + nw <= L - 0.05:
                fr.prism(trim, isl.arch_opening(nw * 0.8, z0, z0 + tier_h * 0.35, 0.8, 4, s + nw / 2),
                         0.0, proj, "Stone" if t % 2 else "Stone_Dark")
                s += nw
        fr.prism(trim, [(lo, d_lo[2] + 0.7), (hi, d_lo[2] + 0.7), (hi, deck_top - 0.6), (lo, deck_top - 0.6)],
                 0.0, 0.04, "Tile_Teal")
        fr.prism(neon, [(lo, deck_top - 0.35), (hi, deck_top - 0.35), (hi, deck_top - 0.3), (lo, deck_top - 0.3)],
                 0.0, 0.05, "Neon_Cyan")

    # ── roof kiosk + dome ────────────────────────────────────────────────────
    K = B["Tower_Kiosk"]
    c8 = math.cos(math.pi / 8)
    ro, ri = (KIOSK_RI + KIOSK_T) / c8, KIOSK_RI / c8
    for j in range(8):
        ang = j * math.pi / 4                          # side normal; j even = E/N/W/S
        a0, a1 = ang - math.pi / 8, ang + math.pi / 8
        oc0 = (cx + ro * math.cos(a0), cy + ro * math.sin(a0))
        oc1 = (cx + ro * math.cos(a1), cy + ro * math.sin(a1))
        ic0 = (cx + ri * math.cos(a0), cy + ri * math.sin(a0))
        ic1 = (cx + ri * math.cos(a1), cy + ri * math.sin(a1))
        nrm = Vector((math.cos(ang), math.sin(ang), 0))
        tan = Vector((-math.sin(ang), math.cos(ang), 0))
        if j % 2:
            K.plan_prism([oc0, oc1, ic1, ic0], deck_top, kiosk_top, "Stone")
            fr = Frame(Vector((cx, cy, 0)) + nrm * (KIOSK_RI + KIOSK_T), tan, nrm, 0)
            fr.prism(trim, isl.arch_band(1.6, deck_top + 2.4, 0.12, 0.8, 6, 0.0, legs_to=deck_top + 0.6),
                     0.0, 0.04, "Tile_Teal")
            continue
        mid_o = Vector((cx, cy, 0)) + nrm * (KIOSK_RI + KIOSK_T)
        mid_i = Vector((cx, cy, 0)) + nrm * KIOSK_RI
        dl_o, dr_o = mid_o - tan * DOOR_W / 2, mid_o + tan * DOOR_W / 2
        dl_i, dr_i = mid_i - tan * DOOR_W / 2, mid_i + tan * DOOR_W / 2
        K.plan_prism([oc0, dl_o[:2], dl_i[:2], ic0], deck_top, kiosk_top, "Stone")
        K.plan_prism([dr_o[:2], oc1, ic1, dr_i[:2]], deck_top, kiosk_top, "Stone")
        fr = Frame(mid_o, tan, nrm, 0)
        spring = deck_top + 2.8
        fr.prism(K, isl.arch_head(DOOR_W, spring, kiosk_top, 0.8, 8, 0.0), 0.0, -KIOSK_T, "Stone")
        for i, q in enumerate(isl.voussoirs(DOOR_W, spring, 0.3, 0.8, 8, 0.0)):
            fr.prism(trim, q, 0.0, 0.05, "Stone" if i % 2 else "Stone_Dark")
        fr.prism(neon, isl.arch_band(DOOR_W + 0.6, spring, 0.06, 0.8, 8, 0.0, legs_to=deck_top + 0.05),
                 0.05, 0.08, "Neon_Magenta")
    D = B["Tower_Dome"]
    D.plan_prism(isl.ngon(cx, cy, ro + 0.25, 8, math.pi / 8), kiosk_top, kiosk_top + 0.45, "Stone_Dark")
    rb = KIOSK_RI + 0.2
    D.revolve(isl.pointed_dome_profile(rb, 9.5, 10), cx, cy, kiosk_top + 0.45, 32, "Tile_Teal")
    for k in range(32):                                # thin neon ring at the dome's foot
        t0, t1 = 2 * math.pi * k / 32, 2 * math.pi * (k + 1) / 32
        neon.plan_prism([(cx + r * math.cos(t), cy + r * math.sin(t)) for r, t in
                         ((rb - 0.02, t0), (rb + 0.06, t0), (rb + 0.06, t1), (rb - 0.02, t1))],
                        kiosk_top + 0.5, kiosk_top + 0.58, "Neon_Cyan")
    apex = kiosk_top + 0.45 + 9.5
    trim.ngon_prism(cx, cy, 0.35, apex - 0.3, apex + 0.6, 8, "Gold")
    trim.revolve([(0.55, 0), (0.62, 0.3), (0.5, 0.65), (0.0, 0.85)], cx, cy, apex + 0.6, 12, "Gold")
    trim.ngon_prism(cx, cy, 0.08, apex + 1.4, apex + 3.2, 6, "Gold")

    # ── lanterns: one per enclosed floor between stairwell and wall, one in the kiosk ──
    # (alternating sides so neighbouring floors don't stack; anchors made in main())
    lan = B["Tower_Lanterns"]
    # storeys are ~12 m tall: long chains bring the glow ~4 m above each floor
    floors_ceils = [(s1t, s2b), (s2t, s3b), (s3t, d_lo[2])]
    lights = []
    for f, (flr, ceil) in enumerate(floors_ceils):
        side = 1 if f % 2 == 0 else -1
        x = cx + side * (WELL + (m["x1"] - cx - WELL) * 0.45)
        lights.append((f"tower_f{f + 1}", isl.lantern(lan, x, cy, ceil, drop=max(0.9, ceil - flr - 4.6))))
    lights.append(("tower_kiosk", isl.lantern(lan, cx + (STAIR_R_IN + KIOSK_RI) / 2, cy, kiosk_top - 0.2, drop=1.2)))

    return B, stair_report, lights, dict(ground_top=ground_top, slabs=m["slabs"], wall_top=wall_top,
                                 deck=(float(d_lo[2]), float(deck_top)), apex=apex)


def delete_generated(name):
    obj = bpy.data.objects.get(name)
    if obj is None or obj.name.startswith(level.ORIG_PREFIX):
        return False
    uid = obj.get("ic_uid")
    if uid:
        for p in [p for p in bpy.data.objects if proxy.is_proxy(p) and p.get("ic_source_uid") == uid]:
            proxy.delete(p)
    me = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    if me is not None and me.users == 0:
        bpy.data.meshes.remove(me)
    return True


def main():
    m = measure()
    removed = [n for n in OLD_GENERATED if delete_generated(n)]
    hole = bpy.data.objects.get("CTRL_Hole.001")
    if hole is not None:
        level.retire(hole)
    B, stair_report, lights, info = build(m)
    col = bpy.data.collections["Building"]
    isl.clear_light_anchors("tower_")
    for lid, pos in lights:
        isl.light_anchor(lid, pos, col, color="#ffb46b", intensity=1.0, light_range=9.0)
    lines = []
    for name, b in B.items():
        me = b.build(name)
        level.replace_object(name, me, col)
        nq = sum(1 for p in me.polygons if len(p.vertices) != 4)
        lines.append(f"{name:17s} {len(me.polygons):6d} faces {mesh_ops.tri_count(me):6d} tris  "
                     f"{len(mesh_ops.island_indices(me)):4d} parts  ({nq} n-gon/tri faces)")
    print("removed old:", removed or "none")
    print(f"footprint x {m['x0']:.2f}..{m['x1']:.2f}  y {m['y0']:.2f}..{m['y1']:.2f}  (kept)")
    print(f"floors: ground {info['ground_top']:.2f}, " + ", ".join(f"{t:.2f}" for _, t in info['slabs'])
          + f"; walls to {info['wall_top']:.2f}; roof deck {info['deck'][0]:.2f}..{info['deck'][1]:.2f}; "
          f"dome apex {info['apex']:.1f}")
    for line in stair_report:
        print(line)
    for lid, pos in lights:
        print(f"lantern LIGHT_{lid} at ({pos[0]:.2f}, {pos[1]:.2f}, {pos[2]:.2f})")
    for line in lines:
        print(line)


level.backup("tower", args)
main()
level.undo_push("build tower")
