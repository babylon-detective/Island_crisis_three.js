"""Creating, hashing and styling collision proxy objects."""
from __future__ import annotations

import hashlib
import json
import uuid
from contextlib import contextmanager

import bmesh
import bpy
import numpy as np

ROOT = "Colliders"
REVIEW = "Colliders_Review"
MANUAL = "Colliders_Manual"

KIND_COLORS = {
    "wall": (0.90, 0.20, 0.20), "pillar": (0.95, 0.45, 0.20), "rock": (0.55, 0.55, 0.55),
    "floor": (0.20, 0.80, 0.30), "platform": (0.20, 0.80, 0.60), "terrain": (0.10, 0.45, 0.15),
    "roof": (0.30, 0.50, 0.90), "stair": (0.95, 0.85, 0.10), "ramp": (0.85, 0.75, 0.20),
    "trunk": (0.55, 0.35, 0.15), "prop": (0.70, 0.40, 0.80),
}
FLAG_COLOR = (1.0, 0.0, 1.0)   # review / orphan
CLOSED_SHAPES = {"box", "cylinder", "capsule", "convex"}

PROP_KEYS = ("ic_kind", "ic_shape", "ic_surface", "ic_tags", "ic_id", "ic_params", "ic_source",
             "ic_source_uid", "ic_rule", "ic_status", "ic_src_hash", "ic_gen_hash")


# ── collections ─────────────────────────────────────────────────────────────

def collection(name: str, parent: bpy.types.Collection | None = None) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
    if col.users == 0:   # not linked under any collection yet
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def root() -> bpy.types.Collection:
    return collection(ROOT)


def kind_collection(kind: str) -> bpy.types.Collection:
    return collection(f"{ROOT}_{kind}", root())


@contextmanager
def colliders_shown():
    """Temporarily un-hide (eye icon) Colliders and its sub-collections in the view layer.

    Designers hide them while working; export uses use_visible, so they must be shown
    for the export itself. The previous state is restored afterwards.
    """
    changed = []

    def walk(lc):
        if lc.name.startswith(ROOT) and lc.hide_viewport:
            lc.hide_viewport = False
            changed.append(lc)
        for c in lc.children:
            walk(c)

    walk(bpy.context.view_layer.layer_collection)
    bpy.context.view_layer.update()
    try:
        yield [lc.name for lc in changed]
    finally:
        for lc in changed:
            lc.hide_viewport = True


def move_to(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


# ── hashing ─────────────────────────────────────────────────────────────────

def _coords(me) -> np.ndarray:
    a = np.empty(len(me.vertices) * 3)
    me.vertices.foreach_get("co", a)
    return a


def source_hash(src, rule: dict) -> str:
    h = hashlib.sha1()
    h.update(np.round(_coords(src.data), 4).tobytes())
    h.update(np.round(np.array(src.scale[:]), 4).tobytes())
    h.update(str(len(src.data.polygons)).encode())
    h.update(json.dumps(rule, sort_keys=True).encode())
    return h.hexdigest()[:16]


def proxy_hash(obj) -> str:
    h = hashlib.sha1()
    h.update(np.round(_coords(obj.data), 4).tobytes())
    h.update(np.round(np.array(obj.matrix_basis), 4).tobytes())
    h.update(np.round(np.array(obj.matrix_parent_inverse), 4).tobytes())
    return h.hexdigest()[:16]


def ensure_uid(src) -> str:
    uid = src.get("ic_uid")
    if not uid:
        uid = uuid.uuid4().hex[:12]
        src["ic_uid"] = uid
    return uid


# ── proxies ─────────────────────────────────────────────────────────────────

def is_proxy(obj) -> bool:
    return obj.type == "MESH" and obj.name.startswith("COL_") and "ic_source_uid" in obj.keys()


def style(obj, flagged: bool = False):
    obj.display_type = "WIRE"
    obj.hide_render = True
    rgb = FLAG_COLOR if flagged else KIND_COLORS.get(obj.get("ic_kind", ""), (0.8, 0.8, 0.8))
    obj.color = (*rgb, 1.0)
    obj.show_in_front = flagged


def create(src, part, index: int, count: int, rule: dict, src_hash: str, uid: str):
    kind = rule["kind"]
    base = f"COL_{kind}_{src.name}"
    name = base if count == 1 else f"{base}_{index:02d}"
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in part.verts], [], [tuple(map(int, f)) for f in part.faces])
    me.validate()
    if part.shape in CLOSED_SHAPES:
        # Runtime capsule tests are one-sided: closed shapes must face outward.
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
    me.update()
    obj = bpy.data.objects.new(name, me)
    kind_collection(kind).objects.link(obj)
    obj.parent = src
    obj.matrix_parent_inverse.identity()
    obj.matrix_basis.identity()

    obj["ic_kind"] = kind
    obj["ic_shape"] = part.shape
    obj["ic_surface"] = rule.get("surface", "stone")
    obj["ic_tags"] = ",".join(rule.get("tags", []))
    obj["ic_id"] = name
    obj["ic_params"] = json.dumps(part.params)
    obj["ic_source"] = src.name
    obj["ic_source_uid"] = uid
    obj["ic_rule"] = rule.get("_name", "")
    obj["ic_status"] = "auto"
    obj["ic_src_hash"] = src_hash
    bpy.context.view_layer.update()
    obj["ic_gen_hash"] = proxy_hash(obj)
    style(obj)
    return obj


def delete(obj):
    me = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    if me is not None and me.users == 0:
        bpy.data.meshes.remove(me)


def tri_count(obj) -> int:
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)
