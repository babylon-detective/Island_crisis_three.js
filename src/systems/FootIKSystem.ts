import * as THREE from 'three'
import type { CollisionSystem } from './CollisionSystem'
import { logger, LogModule } from './Logger'

// ============================================================================
// FOOT IK — procedural ground adaptation on top of the UAL locomotion clips
// ============================================================================
//
// Runs after the animation mixer each frame and edits the sampled pose in
// place (the mixer rewrites it next frame, so nothing accumulates):
//
//   1. Probe the ground under each animated ankle (CollisionSystem.getGroundHit).
//   2. Lower the pelvis by the lower foot's ground offset, so that leg can reach.
//   3. Two-bone analytic IK (thigh → calf → foot) moves each ankle by its own
//      ground offset, keeping the animated knee plane (stride is preserved).
//   4. Rotate planted feet to the ground normal.
//
// Clips are authored on flat ground with the model origin at the feet, so the
// "root plane" is the model's world Y. Ground offsets are measured against it.
// See docs/FOOT_IK.md.

export interface FootIKSettings {
  enabled: boolean
  /** Max the pelvis may drop to let the lower foot reach (m). */
  pelvisMaxDrop: number
  /** Max a foot may be lifted above the root plane (m). */
  footMaxRaise: number
  /** Animated foot height above which the foot counts as swinging (m). */
  plantHeight: number
  /** Max foot tilt toward the ground normal (degrees). */
  footAlignMaxDeg: number
  /** Pelvis offset smoothing time (s). */
  pelvisSmoothing: number
  /** Per-foot offset smoothing time (s). */
  footSmoothing: number
  /** Weight blend time when IK turns on / off (s). */
  blendTime: number
}

export const FOOT_IK_DEFAULTS: FootIKSettings = {
  enabled: true,
  pelvisMaxDrop: 0.35,
  footMaxRaise: 0.45,
  plantHeight: 0.12,
  footAlignMaxDeg: 30,
  pelvisSmoothing: 0.08,
  footSmoothing: 0.05,
  blendTime: 0.15,
}

interface Leg {
  thigh: THREE.Bone
  calf: THREE.Bone
  foot: THREE.Bone
  /** Ankle height above the root plane in the bind pose, in root-local units. */
  restAnkleLocal: number
  offset: number
  // IK result last frame, to detect frames where the mixer did not run
  ikThigh: THREE.Quaternion
  ikCalf: THREE.Quaternion
  ikFoot: THREE.Quaternion
  animThigh: THREE.Quaternion
  animCalf: THREE.Quaternion
  animFoot: THREE.Quaternion
  // debug
  hit: THREE.Vector3
  target: THREE.Vector3
}

interface Rig {
  id: string
  root: THREE.Object3D
  pelvis: THREE.Bone
  legs: [Leg, Leg]
  /** Returns true while IK should be applied (grounded locomotion). */
  isActive: () => boolean
  weight: number
  pelvisOffset: number
  ikPelvisPos: THREE.Vector3
  animPelvisPos: THREE.Vector3
  applied: boolean
}

const UP = new THREE.Vector3(0, 1, 0)

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  let found: THREE.Bone | null = null
  root.traverse(o => {
    if (!found && (o as THREE.Bone).isBone && o.name === name) found = o as THREE.Bone
  })
  return found
}

export class FootIKSystem {
  readonly settings: FootIKSettings = { ...FOOT_IK_DEFAULTS }
  private readonly rigs = new Map<string, Rig>()
  private debugGroup: THREE.Group | null = null

  // scratch
  private readonly _v0 = new THREE.Vector3()
  private readonly _v1 = new THREE.Vector3()
  private readonly _v2 = new THREE.Vector3()
  private readonly _h = new THREE.Vector3()
  private readonly _k = new THREE.Vector3()
  private readonly _a = new THREE.Vector3()
  private readonly _t = new THREE.Vector3()
  private readonly _axis = new THREE.Vector3()
  private readonly _n = new THREE.Vector3()
  private readonly _fwd = new THREE.Vector3()
  private readonly _q0 = new THREE.Quaternion()
  private readonly _q1 = new THREE.Quaternion()
  private readonly _qParent = new THREE.Quaternion()
  private readonly _footWorld: [THREE.Quaternion, THREE.Quaternion] = [new THREE.Quaternion(), new THREE.Quaternion()]
  private readonly _footNormal: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly _plant: [number, number] = [0, 0]
  private readonly _ankle: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly _rootScale = new THREE.Vector3()

  constructor(
    private readonly collisionSystem: CollisionSystem,
    private readonly scene: THREE.Scene,
  ) {}

  /**
   * Add a character with the UAL skeleton (pelvis, thigh_*, calf_*, foot_*).
   * root is the object the controller places at the feet. Returns false when
   * the bones are missing.
   */
  register(id: string, root: THREE.Object3D, isActive: () => boolean): boolean {
    const pelvis = findBone(root, 'pelvis')
    const bones = (['l', 'r'] as const).map(s => ({
      thigh: findBone(root, `thigh_${s}`),
      calf: findBone(root, `calf_${s}`),
      foot: findBone(root, `foot_${s}`),
    }))
    if (!pelvis || bones.some(b => !b.thigh || !b.calf || !b.foot)) {
      logger.warn(LogModule.SYSTEM, `FootIK: ${id} lacks UAL leg bones — skipped`)
      return false
    }

    // Bind-pose ankle heights (root-local), used only to tell planted from swinging feet
    const rest = this.measureRestAnkles(root, bones.map(b => b.foot!) as [THREE.Bone, THREE.Bone])

    const mkLeg = (b: typeof bones[number], restAnkleLocal: number): Leg => ({
      thigh: b.thigh!, calf: b.calf!, foot: b.foot!,
      restAnkleLocal, offset: 0,
      ikThigh: new THREE.Quaternion(), ikCalf: new THREE.Quaternion(), ikFoot: new THREE.Quaternion(),
      animThigh: new THREE.Quaternion(), animCalf: new THREE.Quaternion(), animFoot: new THREE.Quaternion(),
      hit: new THREE.Vector3(), target: new THREE.Vector3(),
    })
    this.rigs.set(id, {
      id, root, pelvis,
      legs: [mkLeg(bones[0], rest[0]), mkLeg(bones[1], rest[1])],
      isActive, weight: 0, pelvisOffset: 0,
      ikPelvisPos: new THREE.Vector3(), animPelvisPos: new THREE.Vector3(),
      applied: false,
    })
    this.refreshDebug()
    logger.info(LogModule.SYSTEM, `FootIK: registered ${id} (rest ankle ${rest.map(r => r.toFixed(3)).join(' / ')})`)
    return true
  }

  unregister(id: string): void {
    if (this.rigs.delete(id)) this.refreshDebug()
  }

  /** The root a character is registered with (null when not registered). */
  getRoot(id: string): THREE.Object3D | null {
    return this.rigs.get(id)?.root ?? null
  }

  has(id: string): boolean {
    return this.rigs.has(id)
  }

  /** Rebuild the debug spheres after the rig set changed. */
  private refreshDebug(): void {
    if (!this.debugGroup) return
    this.setDebug(false)
    this.setDebug(true)
  }

  private measureRestAnkles(root: THREE.Object3D, feet: [THREE.Bone, THREE.Bone]): [number, number] {
    let skinned: THREE.SkinnedMesh | null = null
    root.traverse(o => { if (!skinned && (o as THREE.SkinnedMesh).isSkinnedMesh) skinned = o as THREE.SkinnedMesh })
    const sk = (skinned as THREE.SkinnedMesh | null)?.skeleton
    if (!sk) return [0.1, 0.1]
    // Snapshot, pose to bind, measure, restore (the mixer would overwrite anyway)
    const saved = sk.bones.map(b => [b.position.clone(), b.quaternion.clone(), b.scale.clone()] as const)
    sk.pose()
    root.updateMatrixWorld(true)
    const inv = this._v2
    const out = feet.map(f => {
      f.getWorldPosition(inv)
      root.worldToLocal(inv)
      return inv.y
    }) as [number, number]
    sk.bones.forEach((b, i) => { b.position.copy(saved[i][0]); b.quaternion.copy(saved[i][1]); b.scale.copy(saved[i][2]) })
    root.updateMatrixWorld(true)
    return out
  }

  update(deltaTime: number): void {
    const dt = Math.min(deltaTime, 0.1)
    for (const rig of this.rigs.values()) this.updateRig(rig, dt)
    if (this.debugGroup) this.updateDebug()
  }

  private updateRig(rig: Rig, dt: number): void {
    const s = this.settings
    // Restore the animated pose if the mixer skipped this frame (paused / LOD),
    // so the IK never stacks on its own previous result.
    if (rig.applied) {
      if (rig.pelvis.position.equals(rig.ikPelvisPos)) rig.pelvis.position.copy(rig.animPelvisPos)
      for (const leg of rig.legs) {
        if (leg.thigh.quaternion.equals(leg.ikThigh)) leg.thigh.quaternion.copy(leg.animThigh)
        if (leg.calf.quaternion.equals(leg.ikCalf)) leg.calf.quaternion.copy(leg.animCalf)
        if (leg.foot.quaternion.equals(leg.ikFoot)) leg.foot.quaternion.copy(leg.animFoot)
      }
      rig.applied = false
    }

    const want = s.enabled && rig.root.visible && rig.isActive() ? 1 : 0
    const rate = dt / Math.max(0.01, s.blendTime)
    rig.weight = want > rig.weight ? Math.min(1, rig.weight + rate) : Math.max(0, rig.weight - rate)
    if (rig.weight <= 0) {
      rig.pelvisOffset = 0
      rig.legs[0].offset = 0
      rig.legs[1].offset = 0
      return
    }
    const w = rig.weight * rig.weight * (3 - 2 * rig.weight) // smoothstep

    rig.root.updateMatrixWorld(true)
    rig.root.getWorldScale(this._rootScale)
    const scaleY = this._rootScale.y || 1
    const rootY = rig.root.getWorldPosition(this._v0).y
    this._fwd.set(0, 0, 1).applyQuaternion(rig.root.getWorldQuaternion(this._q0)).setY(0).normalize()

    // Remember the animated pose
    rig.animPelvisPos.copy(rig.pelvis.position)
    for (const leg of rig.legs) {
      leg.animThigh.copy(leg.thigh.quaternion)
      leg.animCalf.copy(leg.calf.quaternion)
      leg.animFoot.copy(leg.foot.quaternion)
    }

    // 1. Ground under each animated ankle
    const kFoot = 1 - Math.exp(-dt / Math.max(0.005, s.footSmoothing))
    for (let i = 0; i < 2; i++) {
      const leg = rig.legs[i]
      const ankle = leg.foot.getWorldPosition(this._ankle[i])
      const restAnkle = leg.restAnkleLocal * scaleY
      const footLift = ankle.y - rootY - restAnkle // animated height of the sole above the root plane
      this._plant[i] = 1 - THREE.MathUtils.smoothstep(footLift, s.plantHeight * 0.4, s.plantHeight)

      let target = 0
      this._footNormal[i].copy(UP)
      const hit = this.collisionSystem.getGroundHit(ankle.x, ankle.z, rootY + s.footMaxRaise + 0.05)
      if (hit && hit.normal.y >= 0.5 && hit.y >= rootY - s.pelvisMaxDrop - 0.15) {
        target = THREE.MathUtils.clamp(hit.y - rootY, -s.pelvisMaxDrop, s.footMaxRaise)
        this._footNormal[i].copy(hit.normal)
        leg.hit.set(ankle.x, hit.y, ankle.z)
      } else {
        leg.hit.set(ankle.x, rootY, ankle.z)
      }
      leg.offset += (target - leg.offset) * kFoot
    }

    // 2. Pelvis: drop so the lower foot can reach its ground
    const pelvisTarget = THREE.MathUtils.clamp(Math.min(rig.legs[0].offset, rig.legs[1].offset, 0), -s.pelvisMaxDrop, 0)
    const kPelvis = 1 - Math.exp(-dt / Math.max(0.005, s.pelvisSmoothing))
    rig.pelvisOffset += (pelvisTarget - rig.pelvisOffset) * kPelvis
    const pelvisDrop = rig.pelvisOffset * w
    if (Math.abs(pelvisDrop) > 1e-5) {
      const p = rig.pelvis.getWorldPosition(this._v1)
      p.y += pelvisDrop
      rig.pelvis.parent!.worldToLocal(p)
      rig.pelvis.position.copy(p)
      rig.pelvis.updateMatrixWorld(true)
    }

    // 3. Leg IK: each ankle goes to animated ankle + its own ground offset
    for (let i = 0; i < 2; i++) {
      const leg = rig.legs[i]
      leg.foot.getWorldQuaternion(this._footWorld[i]) // animated foot orientation
      this._t.copy(this._ankle[i])
      this._t.y += leg.offset * w
      leg.target.copy(this._t)
      this.solveTwoBone(leg, this._t)
    }

    // 4. Planted feet: keep the animated foot orientation, tilted to the ground
    const maxTilt = THREE.MathUtils.degToRad(s.footAlignMaxDeg)
    for (let i = 0; i < 2; i++) {
      const leg = rig.legs[i]
      const n = this._footNormal[i]
      const angle = Math.min(Math.acos(THREE.MathUtils.clamp(n.y, -1, 1)), maxTilt)
      this._q0.identity()
      if (angle > 1e-4) {
        this._axis.crossVectors(UP, n).normalize()
        this._q0.setFromAxisAngle(this._axis, angle * this._plant[i] * w)
      }
      this._q0.multiply(this._footWorld[i]) // desired world orientation
      this.setWorldQuaternion(leg.foot, this._q0)
    }

    // Record the IK result for the skipped-mixer check
    rig.ikPelvisPos.copy(rig.pelvis.position)
    for (const leg of rig.legs) {
      leg.ikThigh.copy(leg.thigh.quaternion)
      leg.ikCalf.copy(leg.calf.quaternion)
      leg.ikFoot.copy(leg.foot.quaternion)
    }
    rig.applied = true
  }

  /**
   * Analytic two-bone IK in world space. Bends the knee to the length the
   * target needs (law of cosines), around the animated knee-plane normal, then
   * swings the thigh so the ankle lands on the target.
   */
  private solveTwoBone(leg: Leg, target: THREE.Vector3): void {
    const H = leg.thigh.getWorldPosition(this._h)
    const K = leg.calf.getWorldPosition(this._k)
    const A = leg.foot.getWorldPosition(this._a)
    const a = H.distanceTo(K)
    const b = K.distanceTo(A)
    if (a < 1e-4 || b < 1e-4) return
    const c = THREE.MathUtils.clamp(H.distanceTo(target), Math.abs(a - b) + 1e-3, (a + b) * 0.999)

    // Knee angle: current vs desired
    const kh = this._v0.subVectors(H, K)
    const ka = this._v1.subVectors(A, K)
    const cur = kh.angleTo(ka)
    const want = Math.acos(THREE.MathUtils.clamp((a * a + b * b - c * c) / (2 * a * b), -1, 1))
    this._axis.crossVectors(kh, ka)
    if (this._axis.lengthSq() < 1e-8) {
      // Straight leg: bend so the knee goes forward (ankle back)
      this._n.copy(ka).addScaledVector(this._fwd, -0.05 * b)
      this._axis.crossVectors(kh, this._n)
    }
    this._axis.normalize()
    const delta = want - cur
    if (Math.abs(delta) > 1e-5) {
      this._q0.setFromAxisAngle(this._axis, delta)
      this.rotateWorld(leg.calf, this._q0)
    }

    // Swing the thigh: hip→ankle onto hip→target
    leg.foot.getWorldPosition(A)
    const from = this._v0.subVectors(A, H).normalize()
    const to = this._v1.subVectors(target, H).normalize()
    if (from.dot(to) < 0.999999) {
      this._q0.setFromUnitVectors(from, to)
      this.rotateWorld(leg.thigh, this._q0)
    }
  }

  /** Apply a world-space rotation to a bone (pre-multiplied), updating its subtree. */
  private rotateWorld(bone: THREE.Object3D, rot: THREE.Quaternion): void {
    bone.getWorldQuaternion(this._q1)
    this._q1.premultiply(rot)
    this.setWorldQuaternion(bone, this._q1)
  }

  private setWorldQuaternion(bone: THREE.Object3D, worldQ: THREE.Quaternion): void {
    bone.parent!.getWorldQuaternion(this._qParent)
    bone.quaternion.copy(this._qParent.invert().multiply(worldQ))
    bone.updateMatrixWorld(true)
  }

  // ==========================================================================
  // DEBUG — spheres at ground hits (green) and IK ankle targets (orange)
  // ==========================================================================

  setDebug(on: boolean): void {
    if (on && !this.debugGroup) {
      this.debugGroup = new THREE.Group()
      this.debugGroup.name = 'FootIKDebug'
      const geo = new THREE.SphereGeometry(0.04, 8, 6)
      const hitMat = new THREE.MeshBasicMaterial({ color: 0x33ff66, depthTest: false })
      const tgtMat = new THREE.MeshBasicMaterial({ color: 0xff9933, depthTest: false })
      for (let i = 0; i < this.rigs.size * 2; i++) {
        const h = new THREE.Mesh(geo, hitMat); h.renderOrder = 999
        const t = new THREE.Mesh(geo, tgtMat); t.renderOrder = 999
        this.debugGroup.add(h, t)
      }
      this.scene.add(this.debugGroup)
    } else if (!on && this.debugGroup) {
      this.scene.remove(this.debugGroup)
      this.debugGroup.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose() })
      this.debugGroup = null
    }
  }

  isDebug(): boolean {
    return this.debugGroup !== null
  }

  private updateDebug(): void {
    let i = 0
    const kids = this.debugGroup!.children
    for (const rig of this.rigs.values()) {
      for (const leg of rig.legs) {
        if (i + 1 >= kids.length) return
        kids[i].position.copy(leg.hit); kids[i].visible = rig.weight > 0
        kids[i + 1].position.copy(leg.target); kids[i + 1].visible = rig.weight > 0
        i += 2
      }
    }
  }

  getState(id = 'player'): { weight: number; pelvisOffset: number; offsets: [number, number] } | null {
    const r = this.rigs.get(id)
    return r ? { weight: r.weight, pelvisOffset: r.pelvisOffset, offsets: [r.legs[0].offset, r.legs[1].offset] } : null
  }
}
