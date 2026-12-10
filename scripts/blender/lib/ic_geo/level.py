"""Level bookkeeping shared by the rebuild scripts: backups, retiring originals,
replacing generated objects in place."""
from __future__ import annotations

from pathlib import Path

import bpy

from ic_colliders import proxy

ORIG_PREFIX = "ORIG_"


def backup(tag: str, args: dict):
    if bpy.data.filepath and args.get("backup", "1") != "0":
        bak = Path(bpy.data.filepath).with_suffix(f".pre-{tag}.blend")
        bpy.ops.wm.save_as_mainfile(filepath=str(bak), copy=True)
        print(f"backup: {bak.name}")


def undo_push(msg: str):
    try:
        bpy.ops.ed.undo_push(message=msg)
    except RuntimeError:
        pass


def source(name: str):
    """The original object to read from: the retired ORIG_<name> copy once it exists."""
    return bpy.data.objects.get(ORIG_PREFIX + name) or bpy.data.objects.get(name)


def retire(obj):
    """Move an original to HIDDEN as ORIG_<name> (kept as reference), hide it, and delete
    its auto-generated collision proxies. Children are retired with it."""
    if obj.name.startswith(ORIG_PREFIX):
        return
    for child in list(obj.children):
        if not proxy.is_proxy(child):
            retire(child)
    uid = obj.get("ic_uid")
    if uid:
        for p in [p for p in bpy.data.objects if proxy.is_proxy(p) and p.get("ic_source_uid") == uid]:
            proxy.delete(p)
    obj.name = ORIG_PREFIX + obj.name
    proxy.move_to(obj, proxy.collection("HIDDEN"))
    obj.hide_set(True)
    obj.hide_render = True


def replace_object(name: str, me, collection, keep_uid: bool = True):
    """Create `name` with mesh `me`, or swap the mesh of the existing generated object
    (keeps its ic_uid, so its collision proxies are updated, not orphaned)."""
    obj = bpy.data.objects.get(name)
    if obj is not None and obj.name.startswith(ORIG_PREFIX):
        obj = None
    if obj is None:
        obj = bpy.data.objects.new(name, me)
        collection.objects.link(obj)
    else:
        old = obj.data
        obj.data = me
        if old is not None and old.users == 0:
            bpy.data.meshes.remove(old)
        if not keep_uid and "ic_uid" in obj.keys():
            del obj["ic_uid"]
    me.name = name
    obj.matrix_world.identity()
    return obj
