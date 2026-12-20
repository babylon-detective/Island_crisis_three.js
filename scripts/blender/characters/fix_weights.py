"""Rebuild the skin weights of a multi-part character on the 65-bone UAL skeleton.

The body is several separate meshes, so every seam opens unless both sides carry
the same weights. This script solves the weights once on a welded copy of the whole
body (bone heat), smooths them as a function of position, and writes the result back
to each part. Head parts stay rigid. Hands and feet keep their painted weights,
apart from the cuff where they meet the arm or leg.

It also drops the vertex groups left over from Rigify (ORG-*, DEF-*, *_twist_*,
neck_02). The skeleton has no such bones, so their weight was silently ignored.

Run on the open file (does not save it):
    python3 scripts/blender/run.py scripts/blender/characters/fix_weights.py
"""
import bpy
from collections import defaultdict
from mathutils.kdtree import KDTree

ARMATURE = 'Armature.001'
RIGID_HEAD = {'TEMPLE.L', 'FACE.L', 'EAR.L'}
KEEP_PAINTED = {'HAND.L', 'FOOT.L'}
SMOOTH_RADIUS = 0.045   # metres-ish (rest-pose units; the body is ~1.8 tall)
MAX_INFLUENCES = 4      # what the game's skinning shader reads
BODY_BONES = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head'] + [
    f'{b}_{s}' for s in 'lr' for b in
    ('clavicle', 'upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot')]


def flip(name):
    return name[:-2] + {'_l': '_r', '_r': '_l'}[name[-2:]] if name[-2:] in ('_l', '_r') else name


def normalised(w, limit=MAX_INFLUENCES):
    top = sorted(w.items(), key=lambda kv: -kv[1])[:limit]
    top = [(k, v) for k, v in top if v > 0.01 * top[0][1]]
    total = sum(v for _, v in top)
    return {k: v / total for k, v in top}


def blend(a, b, t):
    out = defaultdict(float)
    for k, v in a.items():
        out[k] += v * (1 - t)
    for k, v in b.items():
        out[k] += v * t
    return dict(out)


def smoothstep(lo, hi, x):
    t = max(0.0, min(1.0, (x - lo) / (hi - lo)))
    return t * t * (3 - 2 * t)


def body_parts(arm):
    return sorted((o for o in bpy.data.objects if o.type == 'MESH' and o.find_armature() == arm),
                  key=lambda o: o.name)


def painted_weights(obj, bones):
    names = {g.index: g.name for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        w = {names[g.group]: g.weight for g in v.groups if names[g.group] in bones and g.weight > 1e-4}
        out.append(w)
    return out


def solve_heat(arm, parts):
    """Bone-heat weights on a welded, mirrored copy of the body: [(position, weights)]."""
    ctx = bpy.context
    off = [(m, m.show_viewport) for o in parts for m in o.modifiers if m.type == 'ARMATURE']
    for m, _ in off:
        m.show_viewport = False
    dg = ctx.evaluated_depsgraph_get()
    verts, faces = [], []
    for o in parts:
        ev = o.evaluated_get(dg)
        me = ev.to_mesh()
        base = len(verts)
        verts += [o.matrix_world @ v.co for v in me.vertices]
        faces += [[base + i for i in p.vertices] for p in me.polygons]
        ev.to_mesh_clear()
    for m, shown in off:
        m.show_viewport = shown

    mesh = bpy.data.meshes.new('TMP_weights')
    mesh.from_pydata(verts, [], faces)
    proxy = bpy.data.objects.new('TMP_weights', mesh)
    ctx.scene.collection.objects.link(proxy)
    ctx.view_layer.update()

    deform = {b.name: b.use_deform for b in arm.data.bones}
    pose_position = arm.data.pose_position
    arm.data.pose_position = 'REST'
    for b in arm.data.bones:
        b.use_deform = b.name in BODY_BONES
    try:
        bpy.ops.object.select_all(action='DESELECT')
        proxy.select_set(True)
        ctx.view_layer.objects.active = proxy
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.mesh.remove_doubles(threshold=0.006)
        bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        arm.select_set(True)
        ctx.view_layer.objects.active = arm
        bpy.ops.object.parent_set(type='ARMATURE_AUTO')
        weights = painted_weights(proxy, set(BODY_BONES))
        points = [v.co.copy() for v in mesh.vertices]
    finally:
        for b in arm.data.bones:
            b.use_deform = deform[b.name]
        arm.data.pose_position = pose_position
        bpy.data.objects.remove(proxy, do_unlink=True)
        bpy.data.meshes.remove(mesh)
    solved = [(p, w) for p, w in zip(points, weights) if w]
    print(f'heat solve: {len(solved)}/{len(points)} welded vertices weighted')
    return solved


class Field:
    """Weights as a smooth, left/right symmetric function of rest-pose position."""

    def __init__(self, samples):
        self.samples = list(samples)
        for p, w in samples:   # enforce symmetry
            q = p.copy()
            q.x = -q.x
            self.samples.append((q, {flip(k): v for k, v in w.items()}))
        self.tree = KDTree(len(self.samples))
        for i, (p, _) in enumerate(self.samples):
            self.tree.insert(p, i)
        self.tree.balance()

    def at(self, p):
        # below the crotch the legs are close together but must not share weights
        split = p.z < -0.03
        near = [(i, d) for _, i, d in self.tree.find_range(p, SMOOTH_RADIUS * 2)
                if not (split and self.samples[i][0].x * p.x < 0)]
        if len(near) < 6:
            near = [(i, d) for _, i, d in self.tree.find_n(p, 8)
                    if not (split and self.samples[i][0].x * p.x < 0)]
        out = defaultdict(float)
        r = max(SMOOTH_RADIUS, min(d for _, d in near))
        for i, d in near:
            k = 2.718281828 ** (-2 * (d / r) ** 2)
            for b, v in self.samples[i][1].items():
                out[b] += k * v
        total = sum(out.values())
        return {b: v / total for b, v in out.items()}


def weights_for(name, p, field, painted, head_distance):
    if name in RIGID_HEAD:
        return {'Head': 1.0}
    w = field.at(p)
    if name == 'HAND.L':
        return blend(w, painted, smoothstep(0.742, 0.775, abs(p.x)))
    if name == 'FOOT.L':
        return blend(painted, w, smoothstep(-0.90, -0.85, p.z))
    if name == 'NECK':   # meets the rigid head at the jaw, ears and hairline
        return blend({'Head': 1.0}, w, smoothstep(0.012, 0.07, head_distance(p)))
    return w


def write(obj, weights):
    obj.vertex_groups.clear()
    groups = {}
    for i, w in enumerate(weights):
        for b, v in w.items():
            # the Mirror modifier flips _l/_r, so both groups have to exist
            for n in (b, flip(b)):
                if n not in groups:
                    groups[n] = obj.vertex_groups.new(name=n)
            groups[b].add([i], v, 'REPLACE')


def main():
    arm = bpy.data.objects[ARMATURE]
    if bpy.context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    bones = {b.name for b in arm.data.bones}
    parts = body_parts(arm)
    field = Field(solve_heat(arm, parts))
    skull = KDTree(sum(len(o.data.vertices) for o in parts if o.name in RIGID_HEAD))
    for o in parts:
        if o.name in RIGID_HEAD:
            for v in o.data.vertices:
                q = o.matrix_world @ v.co
                skull.insert((abs(q.x), q.y, q.z), 0)
    skull.balance()

    def head_distance(p):
        return skull.find((abs(p.x), p.y, p.z))[2]

    for o in parts:
        painted = painted_weights(o, bones)
        result = []
        for v, old in zip(o.data.vertices, painted):
            p = o.matrix_world @ v.co
            w = weights_for(o.name, p, field, normalised(old), head_distance)
            if abs(p.x) < 1e-3:   # centre line: identical on both sides
                w = blend(w, {flip(k): x for k, x in w.items()}, 0.5)
            result.append(normalised(w))
        write(o, result)
        print(f'{o.name}: {len(result)} vertices, {len(o.vertex_groups)} groups')


main()
