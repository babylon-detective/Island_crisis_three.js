"""Shared helpers for generating Island Crisis item models (scripts/blender/items/).

Art direction (see .claude/agents/asset-pipeline.md):
- low-poly, chunky silhouettes, flat colours; NO baked light (no textures, no
  vertex colours) -- the game lights everything dynamically, day and night.
- Materials are named after entries in public/models/materials/materials.json
  (item_*); the runtime re-applies the registry values, the colours set here
  only make the GLB look right on its own.
- Blender is Z-up; the glTF exporter converts to Y-up. Pivot = base centre.

Everything is built with bmesh (no operators needing a 3D-view context) inside
a temporary collection that is removed after export, so the open file is left
as it was.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

REPO = Path(__file__).resolve().parents[4]
ITEMS_DIR = REPO / "public" / "models" / "items"
REGISTRY = REPO / "public" / "models" / "materials" / "materials.json"


# ── Materials ────────────────────────────────────────────────────────────────

def _hex(h: str) -> tuple[float, float, float, float]:
    h = h.lstrip("#")
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)


_registry: dict | None = None


def registry() -> dict:
    global _registry
    if _registry is None:
        _registry = json.loads(REGISTRY.read_text())["materials"]
    return _registry


def material(name: str) -> bpy.types.Material:
    """A Principled material named exactly like the registry entry."""
    entry = registry().get(name)
    if entry is None:
        raise KeyError(f"{name} is not in materials.json")
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = _hex(entry.get("color", "#808080"))
        bsdf.inputs["Metallic"].default_value = entry.get("metalness", 0.0)
        bsdf.inputs["Roughness"].default_value = entry.get("roughness", 0.7)
        if "emissive" in entry:
            bsdf.inputs["Emission Color"].default_value = _hex(entry["emissive"])
            bsdf.inputs["Emission Strength"].default_value = entry.get("emissiveIntensity", 1.0)
        if entry.get("opacity", 1.0) < 1.0:
            bsdf.inputs["Alpha"].default_value = entry["opacity"]
            if hasattr(mat, "surface_render_method"):
                mat.surface_render_method = "BLENDED"
            elif hasattr(mat, "blend_method"):
                mat.blend_method = "BLEND"
    return mat


# ── Mesh building ────────────────────────────────────────────────────────────

class Part:
    """One bmesh piece with its material slot name and shading."""

    def __init__(self, bm: bmesh.types.BMesh, mat: str, smooth: bool = True):
        self.bm, self.mat, self.smooth = bm, mat, smooth

    def transform(self, m: Matrix) -> "Part":
        bmesh.ops.transform(self.bm, matrix=m, verts=self.bm.verts)
        return self

    def move(self, x=0.0, y=0.0, z=0.0) -> "Part":
        return self.transform(Matrix.Translation((x, y, z)))

    def scale(self, x=1.0, y=1.0, z=1.0) -> "Part":
        return self.transform(Matrix.Diagonal((x, y, z, 1.0)))

    def rotate(self, deg: float, axis: str) -> "Part":
        return self.transform(Matrix.Rotation(math.radians(deg), 4, axis))


def lathe(profile: list[tuple[float, float]], mat: str, segments: int = 12,
          smooth: bool = True, cap_bottom: bool = True, cap_top: bool = True,
          phase_deg: float = 0.0) -> Part:
    """Revolve (radius, z) points around Z. Radius 0 points become poles."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        if r <= 1e-6:
            rings.append([bm.verts.new((0.0, 0.0, z))])
            continue
        ring = []
        for i in range(segments):
            a = math.radians(phase_deg) + 2 * math.pi * i / segments
            ring.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        for i in range(segments):
            j = (i + 1) % segments
            if len(a) == 1:
                bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1:
                bm.faces.new((a[i], b[0], a[j]))
            else:
                bm.faces.new((a[i], b[i], b[j], a[j]))
    if cap_bottom and len(rings[0]) > 1:
        bm.faces.new(list(reversed(rings[0])))
    if cap_top and len(rings[-1]) > 1:
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return Part(bm, mat, smooth)


def box(sx: float, sy: float, sz: float, mat: str, bevel: float = 0.0,
        center=(0.0, 0.0, 0.0)) -> Part:
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1,
                        affect="EDGES", profile=0.5)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return Part(bm, mat, smooth=False)


def tube(p0, p1, r: float, mat: str, segments: int = 8, smooth=True) -> Part:
    """Cylinder from point p0 to p1."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    part = lathe([(r, 0.0), (r, d.length)], mat, segments, smooth)
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    return part.transform(Matrix.Translation(p0) @ rot)


def torus(major: float, minor: float, mat: str, seg_major=16, seg_minor=8) -> Part:
    """Torus in the XZ plane (standing up, hole along Y)."""
    bm = bmesh.new()
    grid = []
    for i in range(seg_major):
        a = 2 * math.pi * i / seg_major
        row = []
        for j in range(seg_minor):
            b = 2 * math.pi * j / seg_minor
            r = major + minor * math.cos(b)
            row.append(bm.verts.new((r * math.cos(a), minor * math.sin(b), r * math.sin(a))))
        grid.append(row)
    for i in range(seg_major):
        for j in range(seg_minor):
            i2, j2 = (i + 1) % seg_major, (j + 1) % seg_minor
            bm.faces.new((grid[i][j], grid[i2][j], grid[i2][j2], grid[i][j2]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return Part(bm, mat, True)


def sphere(r: float, mat: str, segments=10, rings=6, smooth=True) -> Part:
    prof = [(r * math.sin(math.pi * k / rings), -r * math.cos(math.pi * k / rings)) for k in range(rings + 1)]
    return lathe(prof, mat, segments, smooth, cap_bottom=False, cap_top=False)


# ── Assembly + export ────────────────────────────────────────────────────────

def build_object(name: str, parts: list[Part]) -> bpy.types.Object:
    """Join parts into one multi-material mesh object, base centre at origin."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    slots: list[str] = []
    for part in parts:
        if part.mat not in slots:
            slots.append(part.mat)
        idx = slots.index(part.mat)
        tmp = bpy.data.meshes.new("_tmp")
        part.bm.to_mesh(tmp)
        part.bm.free()
        for poly in tmp.polygons:
            poly.material_index = idx
            poly.use_smooth = part.smooth
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    # Pivot: base centre (XY centred, lowest point on Z=0)
    xs = [v.co.x for v in bm.verts]; ys = [v.co.y for v in bm.verts]; zs = [v.co.z for v in bm.verts]
    off = Vector((-(min(xs) + max(xs)) / 2, -(min(ys) + max(ys)) / 2, -min(zs)))
    bmesh.ops.translate(bm, vec=off, verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    for s in slots:
        mesh.materials.append(material(s))
    return bpy.data.objects.new(name, mesh)


def export(item_id: str, parts: list[Part]) -> dict:
    """Build, export public/models/items/<item_id>.glb, clean up. Returns stats."""
    ITEMS_DIR.mkdir(parents=True, exist_ok=True)
    coll = bpy.data.collections.new(f"_item_{item_id}")
    bpy.context.scene.collection.children.link(coll)
    obj = build_object(item_id, parts)
    coll.objects.link(obj)
    tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)

    prev_active = bpy.context.view_layer.objects.active
    for o in bpy.context.view_layer.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    out = ITEMS_DIR / f"{item_id}.glb"
    kwargs = dict(
        filepath=str(out),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
        export_texcoords=False,
        export_normals=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs, export_vertex_color="NONE")
    except TypeError:
        bpy.ops.export_scene.gltf(**kwargs)

    mats = [m.name for m in obj.data.materials]
    mesh = obj.data
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    bpy.data.collections.remove(coll)
    for name in mats:
        m = bpy.data.materials.get(name)
        if m and m.users == 0:
            bpy.data.materials.remove(m)
    if prev_active and prev_active.name in bpy.data.objects:
        bpy.context.view_layer.objects.active = prev_active
    return {"id": item_id, "tris": tris, "bytes": out.stat().st_size, "materials": mats}
