"""Export the open character .blend to the .glb beside it.

Clips keyed on the old Rigify controls (<name>_rigify) do not fit the skeleton and are
left out. Override the target with --arg out=/some/path.glb.

    python3 scripts/blender/run.py scripts/blender/characters/export_character.py
"""
from pathlib import Path
import bpy

ARMATURE = 'Armature.001'
out = globals().get('ARGS', {}).get('out') or str(Path(bpy.data.filepath).with_suffix('.glb'))
if bpy.context.mode != 'OBJECT':
    bpy.ops.object.mode_set(mode='OBJECT')
arm = bpy.data.objects[ARMATURE]
bpy.ops.object.select_all(action='DESELECT')
arm.select_set(True)
for o in bpy.data.objects:
    if o.type == 'MESH' and o.find_armature() == arm:
        o.select_set(True)
bpy.context.view_layer.objects.active = arm

# Same collection the exporter's own "Action Filter" panel fills in.
from io_scene_gltf2 import GLTF2_filter_action
Scene = bpy.types.Scene
had_filter = hasattr(Scene, 'gltf_action_filter')
if not had_filter:
    Scene.gltf_action_filter = bpy.props.CollectionProperty(type=GLTF2_filter_action)
    Scene.gltf_action_filter_active = bpy.props.IntProperty()
action_filter = bpy.data.scenes[0].gltf_action_filter
action_filter.clear()
for action in bpy.data.actions:
    item = action_filter.add()
    item.action = action
    item.keep = not action.name.endswith('_rigify')

tracks = [(t, t.mute) for t in arm.animation_data.nla_tracks]
bpy.ops.export_scene.gltf(
    filepath=out, export_format='GLB', use_selection=True, export_apply=True,
    export_def_bones=True, export_animations=True, export_animation_mode='ACTIONS',
    export_action_filter=True)
for t, mute in tracks:
    t.mute = mute
bpy.data.scenes[0].gltf_action_filter.clear()
if not had_filter:
    del Scene.gltf_action_filter
    del Scene.gltf_action_filter_active
print(f'exported {out}')
