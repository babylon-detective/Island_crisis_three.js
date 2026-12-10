"""Islamic architectural parts as clean low-poly solids (with a light cyberpunk accent).

Everything is built into a Builder: each add_* call makes its own closed loose part
(no shared vertices between parts), so the collider fit `islands_box` gets one box per
part. Flat faces are single n-gons (Blender triangulates them on export), sides are quads.

2D shapes live in a facade plane: (s, z) = (distance along the wall, height). A Frame
maps them to world space: origin + U*s + V*z, extruded along N.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import bpy
import numpy as np
from mathutils import Vector

from . import mesh_ops

# ── materials ────────────────────────────────────────────────────────────────

PALETTE = {
    # name: (base colour, roughness, metallic, emission colour or None)
    "Stone": ((0.82, 0.72, 0.56), 0.85, 0.0, None),
    "Stone_Dark": ((0.45, 0.36, 0.28), 0.8, 0.0, None),
    "Tile_Teal": ((0.06, 0.42, 0.45), 0.35, 0.1, None),
    "Metal_Dark": ((0.07, 0.08, 0.10), 0.4, 0.85, None),
    "Gold": ((0.85, 0.62, 0.22), 0.3, 1.0, None),
    "Neon_Cyan": ((0.10, 0.90, 1.00), 0.5, 0.0, (0.10, 0.90, 1.00)),
    "Neon_Magenta": ((1.00, 0.15, 0.75), 0.5, 0.0, (1.00, 0.15, 0.75)),
    "Lantern_Glow": ((1.00, 0.72, 0.42), 0.6, 0.0, (1.00, 0.70, 0.40)),
}


def material(name: str):
    m = bpy.data.materials.get(name)
    if m is not None:
        return m
    color, rough, metal, emit = PALETTE.get(name, ((0.8, 0.8, 0.8), 0.8, 0.0, None))
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit is not None:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.0   # subtle: no bloom in game
    m.diffuse_color = (*color, 1.0)
    return m


# ── builder ──────────────────────────────────────────────────────────────────

class Builder:
    def __init__(self):
        self.verts: list = []
        self.faces: list = []
        self.mats: list = []
        self.names: list[str] = []

    def _mat(self, name: str) -> int:
        if name not in self.names:
            self.names.append(name)
        return self.names.index(name)

    def _v(self, p) -> int:
        self.verts.append((float(p[0]), float(p[1]), float(p[2])))
        return len(self.verts) - 1

    def prism(self, poly, origin, U, V, N, depth: float, mat: str):
        """Extrude a closed 2D polygon (in the U/V plane at origin) by depth along N."""
        pts = []
        for p in poly:
            if not pts or math.dist(p, pts[-1]) > 1e-6:
                pts.append(p)
        if len(pts) > 2 and math.dist(pts[0], pts[-1]) < 1e-6:
            pts.pop()
        if len(pts) < 3 or abs(depth) < 1e-6:
            return
        o, U, V, N = (np.asarray(a, float) for a in (origin, U, V, N))
        front = [self._v(o + U * s + V * z) for s, z in pts]
        back = [self._v(o + U * s + V * z + N * depth) for s, z in pts]
        mi = self._mat(mat)
        n = len(pts)
        self.faces.append(front)
        self.faces.append(back[::-1])
        self.mats += [mi, mi]
        for k in range(n):
            j = (k + 1) % n
            self.faces.append([front[k], front[j], back[j], back[k]])
            self.mats.append(mi)

    def box(self, mn, mx, mat: str):
        (x0, y0, z0), (x1, y1, z1) = mn, mx
        self.prism([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], (0, 0, z0), (1, 0, 0), (0, 1, 0), (0, 0, 1),
                   z1 - z0, mat)

    def plan_prism(self, poly_xy, z0: float, z1: float, mat: str):
        """Vertical prism from a plan (x, y) polygon."""
        self.prism(poly_xy, (0, 0, z0), (1, 0, 0), (0, 1, 0), (0, 0, 1), z1 - z0, mat)

    def ngon_prism(self, cx, cy, r, z0, z1, sides: int, mat: str, rot: float = 0.0):
        self.plan_prism(ngon(cx, cy, r, sides, rot), z0, z1, mat)

    def revolve(self, profile, cx, cy, z0, segments: int, mat: str):
        """Closed solid of revolution; profile = [(r, dz)] from the base outwards/upwards.
        A last point with r == 0 becomes a pole."""
        mi = self._mat(mat)
        rings = []
        pole = None
        for r, dz in profile:
            if r < 1e-6:
                pole = self._v((cx, cy, z0 + dz))
                break
            rings.append([self._v((cx + r * math.cos(2 * math.pi * k / segments),
                                   cy + r * math.sin(2 * math.pi * k / segments), z0 + dz))
                          for k in range(segments)])
        for a, b in zip(rings, rings[1:]):
            for k in range(segments):
                j = (k + 1) % segments
                self.faces.append([a[k], a[j], b[j], b[k]])
                self.mats.append(mi)
        if pole is not None:
            last = rings[-1]
            for k in range(segments):
                self.faces.append([last[k], last[(k + 1) % segments], pole])
                self.mats.append(mi)
        else:
            self.faces.append(rings[-1][:])
            self.mats.append(mi)
        self.faces.append(rings[0][::-1])     # base cap
        self.mats.append(mi)

    def build(self, name: str):
        """A new mesh (not linked), outward normals, flat shading."""
        me = mesh_ops.build_mesh(name, np.array(self.verts), self.faces, self.mats,
                                 [material(n) for n in self.names])
        mesh_ops.cleanup(me, weld=None, quads=False)
        mesh_ops.smooth_by_angle(me, 40.0)
        return me


# ── 2D shapes ────────────────────────────────────────────────────────────────

def ngon(cx, cy, r, sides, rot=0.0):
    return [(cx + r * math.cos(rot + 2 * math.pi * k / sides), cy + r * math.sin(rot + 2 * math.pi * k / sides))
            for k in range(sides)]


def arch_rise(w: float, k: float) -> float:
    """Height of a two-centred pointed arch of span w and radius k*w (k > 0.5)."""
    return w * math.sqrt(k * k - (k - 0.5) ** 2)


def arch_curve(w: float, spring: float, k: float = 0.8, n: int = 8, cu: float = 0.0):
    """Pointed arch from the left springing point over the apex to the right one."""
    r = k * w
    cl = (k - 0.5) * w
    a_max = math.acos(cl / r)
    left = [(cu + cl - r * math.cos(a), spring + r * math.sin(a)) for a in np.linspace(0, a_max, n + 1)]
    right = [(2 * cu - u, z) for u, z in reversed(left[:-1])]
    return left + right


def arch_head(w: float, spring: float, top: float, k: float = 0.8, n: int = 8, cu: float = 0.0):
    """Wall panel above an arched opening: from the springing line up to `top`."""
    c = arch_curve(w, spring, k, n, cu)
    return [(cu - w / 2, top)] + c + [(cu + w / 2, top)]


def arch_opening(w: float, sill: float, spring: float, k: float = 0.8, n: int = 8, cu: float = 0.0):
    """Outline of an arched opening (rectangle from the sill + pointed top)."""
    c = arch_curve(w, spring, k, n, cu)
    return [(cu - w / 2, sill), (cu + w / 2, sill)] + c[::-1]


def arch_band(w: float, spring: float, width: float, k: float = 0.8, n: int = 8, cu: float = 0.0,
              legs_to: float | None = None):
    """Outline band hugging an arch (for neon and mouldings), optionally running down the jambs."""
    inner = arch_curve(w, spring, k, n, cu)
    outer = arch_curve(w + 2 * width, spring, k, n, cu)
    if legs_to is not None:
        inner = [(cu - w / 2, legs_to)] + inner + [(cu + w / 2, legs_to)]
        outer = [(cu - w / 2 - width, legs_to)] + outer + [(cu + w / 2 + width, legs_to)]
    return outer + inner[::-1]


def voussoirs(w: float, spring: float, width: float, k: float = 0.8, n: int = 8, cu: float = 0.0):
    """Arch ring split into blocks (for ablaq: alternating stone colours)."""
    inner = arch_curve(w, spring, k, n, cu)
    outer = arch_curve(w + 2 * width, spring, k, n, cu)
    return [[inner[i], inner[i + 1], outer[i + 1], outer[i]] for i in range(len(inner) - 1)]


def star(cx, cy, r_out, r_in, points=8, rot=0.0):
    out = []
    for k in range(points * 2):
        r = r_out if k % 2 == 0 else r_in
        a = rot + math.pi * k / points
        out.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return out


def merlons(length: float, base: float, mw: float = 0.9, gap: float = 0.45):
    """Stepped (Islamic) crenellation outline along [0, length], bottom at 0."""
    n = max(1, int((length + gap) // (mw + gap)))
    pad = (length - (n * mw + (n - 1) * gap)) / 2
    top = [(0.0, base)]
    for i in range(n):
        a = pad + i * (mw + gap)
        b = a + mw
        s = mw * 0.18
        top += [(a, base), (a, base + 0.35), (a + s, base + 0.35), (a + s, base + 0.65),
                (a + 2 * s, base + 0.65), ((a + b) / 2, base + 0.95),
                (b - 2 * s, base + 0.65), (b - s, base + 0.65), (b - s, base + 0.35), (b, base + 0.35), (b, base)]
    top.append((length, base))
    return [(0.0, 0.0), (length, 0.0)] + top[::-1]


def lattice_bars(u0, u1, z0, z1, spacing=0.55, bar=0.07):
    """Diamond (45°) lattice bars clipped to a rectangle: list of 4-point polygons."""
    h = z1 - z0
    out = []
    for sgn in (1, -1):
        # lines u = c + sgn * (z - z0)
        c = u0 - h if sgn > 0 else u0
        c_end = u1 if sgn > 0 else u1 + h
        while c <= c_end + 1e-9:
            za, zb = z0, z1
            ua, ub = c, c + sgn * h
            # clip the segment to u in [u0, u1]
            t0, t1 = 0.0, 1.0
            du = ub - ua
            for lim, side in ((u0, -1), (u1, 1)):
                if abs(du) > 1e-12:
                    t = (lim - ua) / du
                    if (du > 0) == (side > 0):
                        t1 = min(t1, t)
                    else:
                        t0 = max(t0, t)
            c += spacing
            if t0 >= t1:
                continue
            a = (ua + du * t0, za + h * t0)
            b = (ua + du * t1, za + h * t1)
            if math.dist(a, b) < 0.2:
                continue
            d = np.subtract(b, a)
            d = d / np.linalg.norm(d)
            nrm = np.array([-d[1], d[0]]) * bar / 2
            out.append([tuple(np.add(a, nrm)), tuple(np.add(b, nrm)), tuple(np.subtract(b, nrm)),
                        tuple(np.subtract(a, nrm))])
    return out


def pointed_dome_profile(rb: float, h: float, rings: int = 10):
    """(r, dz) from the base to the apex of a two-centred (ogival) dome."""
    rc = (rb * rb + h * h) / (2 * rb)
    out = []
    for i in range(rings + 1):
        z = h * (1 - (1 - i / rings) ** 1.15)
        r = (rb - rc) + math.sqrt(max(rc * rc - z * z, 0.0))
        out.append((max(r, 0.0) if i < rings else 0.0, z))
    return out


# ── frames ───────────────────────────────────────────────────────────────────

@dataclass
class Frame:
    """A vertical wall plane: world = origin + U*s + Z*z; N points outward."""
    origin: Vector
    U: Vector
    N: Vector
    length: float

    @property
    def V(self):
        return Vector((0, 0, 1))

    def prism(self, b: Builder, poly, depth_from: float, depth_to: float, mat: str):
        """Extrude between two offsets along N (negative = into the wall)."""
        o = self.origin + self.N * depth_from
        b.prism(poly, o, self.U, self.V, self.N, depth_to - depth_from, mat)

    def at(self, s: float, z: float, d: float = 0.0) -> Vector:
        return self.origin + self.U * s + Vector((0, 0, z)) + self.N * d


# ── lanterns (lit at runtime by src/systems/LocalLightSystem.ts) ────────────

LIGHT_PREFIX = "LIGHT_"


def lantern(b: "Builder", x: float, y: float, ceiling: float, drop: float = 0.8, size: float = 0.32):
    """Hanging brass lantern into Builder `b` (use a no-collider object such as *_Trim).
    A chain from `ceiling` down `drop` m, a hexagonal Gold cage and an emissive
    Lantern_Glow core. Returns the glow centre (x, y, z) for the LIGHT_ anchor."""
    top = ceiling - drop
    b.ngon_prism(x, y, 0.025, top, ceiling, 4, "Gold")                       # chain
    b.ngon_prism(x, y, size * 0.45, top - 0.06, top, 6, "Gold")              # cap ring
    b.revolve([(size * 0.45, 0), (size * 0.15, 0.12), (0.0, 0.2)], x, y, top - 0.06 - 0.2, 6, "Gold")
    body_top, body_bot = top - 0.06, top - 0.06 - size * 1.6
    b.ngon_prism(x, y, size * 0.38, body_bot + 0.04, body_top - 0.04, 6, "Lantern_Glow")   # core
    for k in range(6):                                                       # cage ribs
        a = k * math.pi / 3
        rx, ry = x + size * 0.48 * math.cos(a), y + size * 0.48 * math.sin(a)
        b.ngon_prism(rx, ry, 0.03, body_bot, body_top, 4, "Gold")
    b.ngon_prism(x, y, size * 0.5, body_bot - 0.05, body_bot, 6, "Gold")     # base plate
    b.revolve([(size * 0.3, 0), (0.0, size * 0.5)], x, y, body_bot - 0.05 - size * 0.5, 6, "Gold")
    return (x, y, (body_top + body_bot) / 2)


def light_anchor(name: str, pos, collection, color: str = "#ffb46b", intensity: float = 1.0,
                 light_range: float = 8.0, mode: str = "always"):
    """Create or update the Empty LIGHT_<name> at `pos` with ic_light_* custom properties
    (exported as glTF extras -> userData). Returns the object."""
    full = name if name.startswith(LIGHT_PREFIX) else LIGHT_PREFIX + name
    obj = bpy.data.objects.get(full)
    if obj is not None and obj.type != "EMPTY":
        raise RuntimeError(f"{full} exists and is not an Empty")
    if obj is None:
        obj = bpy.data.objects.new(full, None)
        obj.empty_display_type = "SPHERE"
        obj.empty_display_size = 0.3
        collection.objects.link(obj)
    obj.location = Vector(pos)
    obj["ic_light_color"] = color
    obj["ic_light_intensity"] = float(intensity)
    obj["ic_light_range"] = float(light_range)
    obj["ic_light_mode"] = mode
    obj.hide_viewport = False
    obj.hide_set(False)                 # use_visible export skips hidden objects
    return obj


def clear_light_anchors(prefix: str):
    """Delete LIGHT_<prefix>* empties (a rebuild re-creates them)."""
    for o in [o for o in bpy.data.objects if o.name.startswith(LIGHT_PREFIX + prefix) and o.type == "EMPTY"]:
        bpy.data.objects.remove(o, do_unlink=True)
