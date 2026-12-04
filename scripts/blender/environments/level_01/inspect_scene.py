"""Read-only overview of level_01.blend: collections, object types, COL_* collision meshes.

Run: python3 scripts/blender/run.py --expect level_01.blend scripts/blender/level_01/inspect_scene.py
"""
import bpy
from collections import Counter

print("File:", bpy.data.filepath)
print("Objects by type:", dict(Counter(o.type for o in bpy.data.objects)))


def walk(coll, depth=0):
    print("  " * depth + f"[{coll.name}] {len(coll.objects)} objects")
    for child in coll.children:
        walk(child, depth + 1)


walk(bpy.context.scene.collection)

col = [o for o in bpy.data.objects if o.name.startswith("COL_")]
print(f"\nCOL_* collision objects: {len(col)}")
for o in sorted(col, key=lambda o: o.name):
    tris = sum(len(p.vertices) - 2 for p in o.data.polygons) if o.type == "MESH" else 0
    print(f"  {o.name:40s} tris={tris:6d} loc={tuple(round(v, 2) for v in o.location)}")
