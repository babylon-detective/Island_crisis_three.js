"""Retarget actions keyed on the old Rigify control rig to the 65-bone UAL skeleton.

Ginga_01 and Rasteira_01 key controls such as hand_ik.L that the UAL skeleton does
not have. This regenerates the control rig from metarig.001, poses it, copies the
world-space rotation of each deform bone to its UAL bone, and stores the result under
the original name. The source is kept as <name>_rigify. Both sources hold one key, so
the pose is held for HOLD frames (a zero-length clip breaks the game's mixer).

    python3 scripts/blender/run.py scripts/blender/characters/retarget_rigify_poses.py
"""
import addon_utils
import bpy

ARMATURE, METARIG = 'Armature.001', 'metarig.001'
CLIPS = ['Ginga_01', 'Rasteira_01']
HOLD = 24
MAP = {'pelvis': 'spine', 'spine_01': 'spine.001', 'spine_02': 'spine.002', 'spine_03': 'spine.003',
       'neck_01': 'spine.004', 'Head': 'spine.006'}
for s, S in (('l', 'L'), ('r', 'R')):
    MAP.update({f'clavicle_{s}': f'shoulder.{S}', f'upperarm_{s}': f'upper_arm.{S}',
                f'lowerarm_{s}': f'forearm.{S}', f'hand_{s}': f'hand.{S}', f'thigh_{s}': f'thigh.{S}',
                f'calf_{s}': f'shin.{S}', f'foot_{s}': f'foot.{S}', f'ball_{s}': f'toe.{S}'})


def make_rig():
    ctx = bpy.context
    was_enabled = addon_utils.check('rigify')[1]
    if not was_enabled:
        addon_utils.enable('rigify', default_set=True)
    before = set(bpy.data.objects)
    meta = bpy.data.objects[METARIG]
    hidden = meta.hide_get()
    meta.hide_set(False)
    bpy.ops.object.select_all(action='DESELECT')
    meta.select_set(True)
    ctx.view_layer.objects.active = meta
    bpy.ops.pose.rigify_generate()
    meta.hide_set(hidden)
    new = [o for o in bpy.data.objects if o not in before]
    return next(o for o in new if o.type == 'ARMATURE'), new, was_enabled


def retarget(name, rig, arm):
    src = bpy.data.actions.get(f'{name}_rigify')
    if src is None:
        src = bpy.data.actions[name]
        src.name = f'{name}_rigify'
        src.use_fake_user = True
    old = bpy.data.actions.get(name)
    if old:
        bpy.data.actions.remove(old)
    rig.animation_data_create()
    rig.animation_data.action = src
    rig.animation_data.action_slot = src.slots[0]
    scene = bpy.context.scene
    scene.frame_set(1)
    bpy.context.view_layer.update()

    out = bpy.data.actions.new(name)
    out.use_fake_user = True
    arm.animation_data.action = out
    for pb in arm.pose.bones:
        pb.matrix_basis.identity()
    bpy.context.view_layer.update()
    for bone in arm.data.bones:   # parents come first
        pb = arm.pose.bones[bone.name]
        source = MAP.get(bone.name)
        if source:
            rest = rig.data.bones[f'DEF-{source}'].matrix_local
            posed = rig.pose.bones[f'DEF-{source}'].matrix
            turn = posed.to_quaternion() @ rest.to_quaternion().inverted()
            m = (turn @ bone.matrix_local.to_quaternion()).to_matrix().to_4x4()
            m.translation = pb.matrix.translation
            if bone.name == 'pelvis':
                offset = bone.matrix_local.translation - rest.translation
                m.translation = posed.translation + turn @ offset
            pb.matrix = m
            bpy.context.view_layer.update()
        pb.rotation_mode = 'QUATERNION'
        for frame in (1, 1 + HOLD):
            pb.keyframe_insert('location', frame=frame)
            pb.keyframe_insert('rotation_quaternion', frame=frame)
            pb.keyframe_insert('scale', frame=frame)
    lows = [round(min((arm.matrix_world @ arm.pose.bones[f'{b}_{s}'].head).z for b in ('foot', 'ball', 'ball_leaf')), 3) for s in 'lr']
    print(f'{name}: retargeted, lowest foot joints l/r = {lows} (rest ball joint -0.936)')


def main():
    if bpy.context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    arm = bpy.data.objects[ARMATURE]
    frame = bpy.context.scene.frame_current
    action, slot = arm.animation_data.action, arm.animation_data.action_slot
    collections, texts = set(bpy.data.collections), set(bpy.data.texts)
    rig, made, was_enabled = make_rig()
    try:
        for name in CLIPS:
            retarget(name, rig, arm)
    finally:
        rig_data = rig.data
        for o in made:
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.armatures.remove(rig_data)
        for c in set(bpy.data.collections) - collections:
            bpy.data.collections.remove(c)
        for t in set(bpy.data.texts) - texts:
            bpy.data.texts.remove(t)
        bpy.data.objects[METARIG].data.rigify_target_rig = None
        if not was_enabled:
            addon_utils.disable('rigify', default_set=True)
        arm.animation_data.action = action
        if slot:
            arm.animation_data.action_slot = slot
        bpy.context.scene.frame_set(frame)


main()
