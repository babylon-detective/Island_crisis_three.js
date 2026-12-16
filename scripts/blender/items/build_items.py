"""Generate the item GLBs in public/models/items/ (one per ItemSystem catalogue id).

    python3 scripts/blender/run.py scripts/blender/items/build_items.py
    python3 scripts/blender/run.py scripts/blender/items/build_items.py --arg only=iron_sword,ether

Category-wide script: runs against any open .blend and leaves it unchanged
(parts are built in a temporary collection and removed after export).
Units: metres, Z-up (exported Y-up), pivot at base centre. The game re-centres
and scales each model (src/systems/ItemModels.ts), so proportions matter more
than absolute size. No textures / vertex colours: lighting is fully dynamic.
"""

import importlib
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[0] / "lib"))
import ic_items  # noqa: E402

importlib.reload(ic_items)
from ic_items import box, export, lathe, sphere, torus, tube  # noqa: E402


# ── Weapons ──────────────────────────────────────────────────────────────────

def iron_sword():
    # Blade: 4-sided lathe = diamond cross-section, flattened on Y
    blade = lathe([(0.05, 0.24), (0.05, 0.86), (0.0, 1.02)], "item_metal", segments=4,
                  smooth=False, phase_deg=0).scale(1.0, 0.28, 1.0)
    fuller = box(0.012, 0.03, 0.5, "item_metal_dark", center=(0, 0, 0.52))
    guard = box(0.3, 0.06, 0.045, "item_metal_dark", bevel=0.012, center=(0, 0, 0.215))
    guard_l = sphere(0.032, "item_metal_dark", 8, 4).move(-0.16, 0, 0.215)
    guard_r = sphere(0.032, "item_metal_dark", 8, 4).move(0.16, 0, 0.215)
    # Grip: leather wrap with ridges
    grip_prof = []
    z = 0.05
    for i in range(5):
        grip_prof += [(0.026, z), (0.022, z + 0.015)]
        z += 0.03
    grip_prof.append((0.026, 0.2))
    grip = lathe(grip_prof, "item_leather", segments=8)
    pommel = lathe([(0.0, 0.0), (0.035, 0.012), (0.045, 0.03), (0.035, 0.05), (0.02, 0.058)],
                   "item_metal_dark", segments=8)
    return [blade, fuller, guard, guard_l, guard_r, grip, pommel]


def slingshot():
    handle = lathe([(0.035, 0.0), (0.04, 0.05), (0.032, 0.32), (0.04, 0.4)], "item_wood", segments=8)
    arm_l = tube((0, 0, 0.38), (-0.17, 0, 0.72), 0.03, "item_wood", 8)
    arm_r = tube((0, 0, 0.38), (0.17, 0, 0.72), 0.03, "item_wood", 8)
    tip_l = sphere(0.036, "item_wood", 8, 4).move(-0.17, 0, 0.72)
    tip_r = sphere(0.036, "item_wood", 8, 4).move(0.17, 0, 0.72)
    wrap = lathe([(0.042, 0.1), (0.042, 0.26)], "item_leather", segments=8)
    band_l = tube((-0.17, 0, 0.7), (-0.03, -0.16, 0.6), 0.011, "item_rubber", 6)
    band_r = tube((0.17, 0, 0.7), (0.03, -0.16, 0.6), 0.011, "item_rubber", 6)
    pouch = box(0.09, 0.035, 0.06, "item_leather", bevel=0.01, center=(0, -0.17, 0.6))
    return [handle, arm_l, arm_r, tip_l, tip_r, wrap, band_l, band_r, pouch]


# ── Consumables ──────────────────────────────────────────────────────────────

def _flask(outer, inner, liquid_mat, segs=14):
    glass = lathe(outer, "item_glass", segments=segs)
    liquid = lathe(inner, liquid_mat, segments=segs)
    return glass, liquid


def potion():
    # Round-bottom flask, green
    outer = [(0.0, 0.0), (0.18, 0.02), (0.3, 0.14), (0.33, 0.3), (0.28, 0.46),
             (0.14, 0.58), (0.09, 0.66), (0.09, 0.8), (0.115, 0.82), (0.115, 0.86)]
    inner = [(0.0, 0.03), (0.16, 0.05), (0.27, 0.15), (0.3, 0.3), (0.25, 0.44), (0.0, 0.44)]
    glass, liquid = _flask(outer, inner, "item_liquid_green")
    cork = lathe([(0.08, 0.8), (0.095, 0.93), (0.0, 0.95)], "item_cork", segments=10)
    return [glass, liquid, cork]


def potion_hp():
    # Taller shouldered bottle, red, with a label band
    outer = [(0.0, 0.0), (0.22, 0.0), (0.24, 0.04), (0.24, 0.5), (0.2, 0.6),
             (0.1, 0.68), (0.085, 0.84), (0.11, 0.86), (0.11, 0.9)]
    inner = [(0.0, 0.03), (0.215, 0.03), (0.215, 0.5), (0.0, 0.5)]
    glass, liquid = _flask(outer, inner, "item_liquid_red", segs=12)
    label = lathe([(0.247, 0.2), (0.247, 0.36)], "item_cloth", segments=12,
                  cap_bottom=False, cap_top=False)
    cork = lathe([(0.075, 0.84), (0.09, 0.97), (0.0, 0.99)], "item_cork", segments=10)
    return [glass, liquid, label, cork]


def ether():
    # Faceted crystal vial with a glowing core and a gold cap (flat-shaded facets)
    outer = [(0.0, 0.0), (0.12, 0.04), (0.24, 0.24), (0.26, 0.42), (0.18, 0.6),
             (0.08, 0.68), (0.08, 0.76)]
    glass = lathe(outer, "item_glass", segments=6, smooth=False)
    liquid = lathe([(0.0, 0.05), (0.1, 0.07), (0.21, 0.25), (0.22, 0.4), (0.0, 0.4)],
                   "item_liquid_blue", segments=6, smooth=False)
    core = sphere(0.08, "item_glow", 6, 4, smooth=False).move(0, 0, 0.3)
    cap = lathe([(0.1, 0.74), (0.11, 0.8), (0.06, 0.86), (0.0, 0.9)], "item_gold", segments=6, smooth=False)
    return [glass, liquid, core, cap]


def antidote():
    # Square apothecary bottle, purple (4-sided lathe rotated 45°)
    outer = [(0.0, 0.0), (0.3, 0.0), (0.31, 0.04), (0.31, 0.5), (0.2, 0.6),
             (0.1, 0.64), (0.1, 0.76)]
    glass = lathe(outer, "item_glass", segments=4, smooth=False, phase_deg=45)
    liquid = lathe([(0.0, 0.03), (0.27, 0.03), (0.27, 0.42), (0.0, 0.42)],
                   "item_liquid_purple", segments=4, smooth=False, phase_deg=45)
    cork = lathe([(0.085, 0.74), (0.1, 0.86), (0.0, 0.88)], "item_cork", segments=10)
    return [glass, liquid, cork]


def phoenix_down():
    # Feather: quill + a flattened leaf-shaped vane, glowing tip, slight lean
    quill = tube((0, 0, 0.0), (0, 0, 0.95), 0.012, "item_cloth", 6)
    vane_prof = [(0.0, 0.12), (0.08, 0.2), (0.14, 0.38), (0.15, 0.56), (0.12, 0.72),
                 (0.07, 0.84), (0.0, 0.92)]
    vane = lathe(vane_prof, "item_feather", segments=8).scale(1.0, 0.12, 1.0)
    tip = lathe([(0.0, 0.76), (0.07, 0.82), (0.045, 0.9), (0.0, 0.97)], "item_glow",
                segments=8).scale(1.0, 0.14, 1.0)
    # Inner plume: a smaller, brighter vane in front gives the feather depth
    plume = lathe([(0.0, 0.2), (0.07, 0.3), (0.09, 0.5), (0.06, 0.68), (0.0, 0.78)],
                  "item_gold", segments=8).scale(1.0, 0.1, 1.0).move(0, -0.012, 0)
    parts = [quill, vane, plume, tip]
    for p in parts:
        p.rotate(10, "Y")
    return parts


# ── Key, material, currency ──────────────────────────────────────────────────

def old_key():
    # Standing key: ring bow on top, shaft down, bit (teeth) at the bottom
    bow = torus(0.14, 0.035, "item_gold", 16, 8).move(0, 0, 0.78)
    collar = lathe([(0.05, 0.6), (0.05, 0.64)], "item_gold", segments=8)
    shaft = tube((0, 0, 0.06), (0, 0, 0.64), 0.03, "item_gold", 8)
    tip = lathe([(0.0, 0.0), (0.035, 0.02), (0.035, 0.06)], "item_gold", segments=8)
    bit_a = box(0.12, 0.035, 0.05, "item_gold", center=(0.075, 0, 0.1))
    bit_b = box(0.08, 0.035, 0.04, "item_gold", center=(0.055, 0, 0.2))
    tooth = box(0.03, 0.035, 0.07, "item_gold", center=(0.125, 0, 0.14))
    return [bow, collar, shaft, tip, bit_a, bit_b, tooth]


def wood_plank():
    plank = box(0.9, 0.26, 0.1, "item_wood", bevel=0.015, center=(0, 0, 0.05))
    grooves = [box(0.76, 0.01, 0.012, "item_leather", center=(0, y, 0.101)) for y in (-0.06, 0.04)]
    nails = [lathe([(0.0, 0.1), (0.02, 0.102), (0.02, 0.11), (0.0, 0.112)], "item_metal_dark",
                   segments=6).move(x, 0, 0) for x in (-0.38, 0.38)]
    return [plank, *grooves, *nails]


def gold_coin():
    # Coin with a raised rim and an embossed star, standing on its edge
    r = 0.36
    disc = lathe([(0.0, 0.0), (r, 0.0), (r, 0.07), (0.0, 0.07)], "item_gold", segments=20, smooth=False)
    rim_f = lathe([(r - 0.04, 0.07), (r, 0.07), (r, 0.085), (r - 0.04, 0.085)], "item_gold",
                  segments=20, smooth=False, cap_bottom=False, cap_top=True)
    rim_b = lathe([(r - 0.04, -0.015), (r, -0.015), (r, 0.0), (r - 0.04, 0.0)], "item_gold",
                  segments=20, smooth=False, cap_bottom=True, cap_top=False)
    star_f = lathe([(0.0, 0.07), (0.16, 0.07), (0.0, 0.095)], "item_gold", segments=5, smooth=False,
                   cap_bottom=False, phase_deg=90)
    star_b = lathe([(0.0, -0.025), (0.16, 0.0), (0.0, 0.0)], "item_gold", segments=5, smooth=False,
                   cap_top=False, phase_deg=90)
    parts = [disc, rim_f, rim_b, star_f, star_b]
    for p in parts:
        p.move(0, 0, -0.035).rotate(90, "X")  # stand the coin up, facing -Y (front)
    return parts


BUILDERS = {
    "iron_sword": iron_sword,
    "slingshot": slingshot,
    "potion": potion,
    "potion_hp": potion_hp,
    "ether": ether,
    "antidote": antidote,
    "phoenix_down": phoenix_down,
    "old_key": old_key,
    "wood_plank": wood_plank,
    "gold_coin": gold_coin,
}

only = [s for s in ARGS.get("only", "").split(",") if s] or list(BUILDERS)  # noqa: F821 (ARGS from run.py)
for item_id in only:
    stats = export(item_id, BUILDERS[item_id]())
    print(f"{stats['id']:<14} {stats['tris']:>5} tris  {stats['bytes'] / 1024:6.1f} KB  {', '.join(stats['materials'])}")
