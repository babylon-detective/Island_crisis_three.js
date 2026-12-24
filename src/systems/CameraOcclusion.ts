import * as THREE from 'three'

// ============================================================================
// CAMERA OCCLUSION
// Keeps the authored dialogue / battle shots readable: checks whether level
// geometry or characters stand between the camera and its subjects, and when
// they do, finds a nearby clear angle, pulls in (widening the FOV so the
// subject keeps its size), or hides the characters in the way for that shot.
//
// The field (third-person) camera has its own per-frame pull-in in
// CameraManager.updateThirdPersonCamera and does not use this.
// ============================================================================

/** A character that can block a shot (or be hidden for one). */
export interface OcclusionActor {
  id: string
  /** Feet position (may be a live reference; it is only read). */
  feet: THREE.Vector3
  /** Root of the character's visual, hidden via render layers. */
  object: THREE.Object3D
}

export interface ShotPose {
  pos: THREE.Vector3
  lookAt: THREE.Vector3
  fov: number
}

export interface ShotRequest {
  pose: ShotPose
  /** Points that must be visible from the camera (chest / head of each subject). */
  subjects: THREE.Vector3[]
  /** Orbit centre for the alternative angles (usually the main subject's chest). */
  pivot: THREE.Vector3
  /** Actor ids that never count as blockers and are never hidden (the shot's subjects). */
  exclude?: Iterable<string>
  /** Horizontal line of action; the mirrored side reflects the camera across it. */
  mirrorAxis?: THREE.Vector3
}

/**
 * clear    — the authored shot is unobstructed
 * adjusted — a nearby angle / mirrored side / pull-in is unobstructed
 * hidden   — level geometry is clear but characters in the way are hidden
 * blocked  — nothing found; the authored shot is kept
 */
export type ShotStatus = 'clear' | 'adjusted' | 'hidden' | 'blocked'

export interface ShotSolution {
  pose: ShotPose
  status: ShotStatus
  /** Actor ids to hide while this shot is on screen. */
  hide: string[]
  /** Which candidate was taken (for cameraShotReport). */
  reason: string
}

interface ShotCheck {
  levelClear: boolean
  actors: string[]
}

/** Capsule used for characters (skinned-mesh raycasts hit the bind pose, so they are unreliable). */
const ACTOR_RADIUS = 0.35
const ACTOR_HEIGHT = 1.8
/** Extra clearance around the line of sight before a character counts as blocking. */
const SIGHT_MARGIN = 0.08
/** Hits closer than this to a subject point are ignored (the subject's own surroundings). */
const SUBJECT_SKIP = 0.2
/** Gap kept between a wall and the camera when pulling in. */
const WALL_PADDING = 0.3
/** Closest a pull-in may bring the camera to the pivot. */
const MIN_PULL_DIST = 1.2
/** Widest FOV a pull-in may widen to. */
const MAX_FOV = 75
/** Render layer hidden actors move to (the cameras render layer 0 only). */
const HIDDEN_LAYER = 30

const TURNS_DEG = [15, -15, 30, -30, 50, -50]
const RISE = 0.6
const RISE_TURNS_DEG = [0, 15, -15, 30, -30]
const MIRROR_TURNS_DEG = [0, 15, -15, 30, -30]
const PULL_STEPS = [0.85, 0.7, 0.55, 0.42, 0.3]

const UP = new THREE.Vector3(0, 1, 0)

/** FOV that keeps a subject the same size after the camera moves to `t` × its distance. */
export function widenFov(fov: number, t: number): number {
  if (t >= 0.999) return fov
  const half = THREE.MathUtils.degToRad(fov) / 2
  const widened = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / Math.max(t, 0.05)))
  return Math.min(Math.max(fov, MAX_FOV), widened)
}

export class CameraOcclusion {
  /** Master switch (debug editor / cameraOcclusion() console command). */
  enabled = true

  private getLevelMeshes: () => THREE.Object3D[]
  private getActors: () => OcclusionActor[] = () => []
  private raycaster = new THREE.Raycaster()

  /** Hidden actor id → saved layer masks of its object tree. */
  private hidden = new Map<string, Map<THREE.Object3D, number>>()

  // Scratch
  private _dir = new THREE.Vector3()
  private _a = new THREE.Vector3()
  private _b = new THREE.Vector3()
  private _c1 = new THREE.Vector3()
  private _c2 = new THREE.Vector3()
  private _tmp = new THREE.Vector3()

  constructor(getLevelMeshes: () => THREE.Object3D[]) {
    this.getLevelMeshes = getLevelMeshes
  }

  setActorProvider(provider: () => OcclusionActor[]): void {
    this.getActors = provider
  }

  // ==========================================================================
  // CHECKS
  // ==========================================================================

  /** True when no level geometry lies between any subject point and the camera. */
  isLevelClear(camPos: THREE.Vector3, subjects: THREE.Vector3[]): boolean {
    const meshes = this.getLevelMeshes()
    if (meshes.length === 0) return true
    for (const s of subjects) {
      if (this.firstLevelHit(s, camPos, meshes) !== null) return false
    }
    return true
  }

  /** Ids of characters (not excluded) whose capsule crosses a line of sight. */
  actorBlockers(camPos: THREE.Vector3, subjects: THREE.Vector3[], exclude?: Iterable<string>): string[] {
    const skip = new Set(exclude ?? [])
    const out: string[] = []
    for (const actor of this.getActors()) {
      if (skip.has(actor.id)) continue
      if (!actor.object.parent || !actor.object.visible) continue
      this._a.copy(actor.feet).y += ACTOR_RADIUS
      this._b.copy(actor.feet).y += ACTOR_HEIGHT - ACTOR_RADIUS
      for (const s of subjects) {
        const d = this.segmentDistance(s, camPos, this._a, this._b)
        if (d < ACTOR_RADIUS + SIGHT_MARGIN) { out.push(actor.id); break }
      }
    }
    return out
  }

  /**
   * Pull the camera toward `subject` so no level geometry sits between them
   * (cheap per-frame guard for tweens and sweeps). Returns true if it moved.
   */
  clampToLevel(subject: THREE.Vector3, camPos: THREE.Vector3): boolean {
    if (!this.enabled) return false
    const meshes = this.getLevelMeshes()
    if (meshes.length === 0) return false
    const hit = this.firstLevelHit(subject, camPos, meshes)
    if (hit === null) return false
    const dist = Math.max(hit - WALL_PADDING, Math.min(0.5, hit))
    this._dir.subVectors(camPos, subject).normalize()
    camPos.copy(subject).addScaledVector(this._dir, dist)
    return true
  }

  private check(camPos: THREE.Vector3, req: ShotRequest): ShotCheck {
    const levelClear = this.isLevelClear(camPos, req.subjects)
    return { levelClear, actors: levelClear ? this.actorBlockers(camPos, req.subjects, req.exclude) : [] }
  }

  /** Distance from `from` to the first level hit on the way to `to`, or null. */
  private firstLevelHit(from: THREE.Vector3, to: THREE.Vector3, meshes: THREE.Object3D[]): number | null {
    this._dir.subVectors(to, from)
    const dist = this._dir.length()
    if (dist < 0.01) return null
    this._dir.divideScalar(dist)
    this.raycaster.set(from, this._dir)
    this.raycaster.near = SUBJECT_SKIP
    this.raycaster.far = dist
    const hits = this.raycaster.intersectObjects(meshes, true)
    return hits.length > 0 ? hits[0].distance : null
  }

  /** Closest distance between segments p1–q1 and p2–q2 (Ericson, Real-Time Collision Detection 5.1.9). */
  private segmentDistance(p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3): number {
    const d1 = this._c1.subVectors(q1, p1)
    const d2 = this._c2.subVectors(q2, p2)
    const r = this._tmp.subVectors(p1, p2)
    const a = d1.dot(d1)
    const e = d2.dot(d2)
    const f = d2.dot(r)
    let s: number
    let t: number
    if (a <= 1e-9 && e <= 1e-9) return r.length()
    if (a <= 1e-9) {
      s = 0
      t = THREE.MathUtils.clamp(f / e, 0, 1)
    } else {
      const c = d1.dot(r)
      if (e <= 1e-9) {
        t = 0
        s = THREE.MathUtils.clamp(-c / a, 0, 1)
      } else {
        const b = d1.dot(d2)
        const denom = a * e - b * b
        s = denom > 1e-9 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0
        t = (b * s + f) / e
        if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1) }
        else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1) }
      }
    }
    // closest points: p1 + d1·s and p2 + d2·t
    const cx = p1.x + d1.x * s - (p2.x + d2.x * t)
    const cy = p1.y + d1.y * s - (p2.y + d2.y * t)
    const cz = p1.z + d1.z * s - (p2.z + d2.z * t)
    return Math.sqrt(cx * cx + cy * cy + cz * cz)
  }

  // ==========================================================================
  // SOLVER
  // ==========================================================================

  /**
   * Find the shot to use. Order: the authored pose; small turns around the
   * pivot (then the same, raised a little); the mirrored side of the line of
   * action; pulling in with a wider FOV. A pose clear of level geometry but
   * not of characters is used with those characters hidden.
   */
  solve(req: ShotRequest): ShotSolution {
    const authored = clonePose(req.pose)
    if (!this.enabled) return { pose: authored, status: 'clear', hide: [], reason: 'occlusion off' }

    const first = this.check(authored.pos, req)
    if (first.levelClear && first.actors.length === 0) {
      return { pose: authored, status: 'clear', hide: [], reason: 'authored' }
    }

    let fallback: { pose: ShotPose; hide: string[]; reason: string } | null =
      first.levelClear ? { pose: authored, hide: first.actors, reason: 'authored' } : null

    const tryPose = (pose: ShotPose, reason: string): ShotSolution | null => {
      const c = this.check(pose.pos, req)
      if (!c.levelClear) return null
      if (c.actors.length === 0) return { pose, status: 'adjusted', hide: [], reason }
      if (!fallback || c.actors.length < fallback.hide.length) fallback = { pose, hide: c.actors, reason }
      return null
    }

    // Turns around the pivot, then raised turns
    for (const deg of TURNS_DEG) {
      const hit = tryPose(this.orbit(authored, req.pivot, deg, 0), `turn ${deg > 0 ? '+' : ''}${deg}°`)
      if (hit) return hit
    }
    for (const deg of RISE_TURNS_DEG) {
      const hit = tryPose(this.orbit(authored, req.pivot, deg, RISE), `rise${deg ? ` ${deg > 0 ? '+' : ''}${deg}°` : ''}`)
      if (hit) return hit
    }
    // Mirrored side of the line of action
    if (req.mirrorAxis && req.mirrorAxis.lengthSq() > 1e-6) {
      const mirrored = this.mirror(authored, req.pivot, req.mirrorAxis)
      for (const deg of MIRROR_TURNS_DEG) {
        const hit = tryPose(this.orbit(mirrored, req.pivot, deg, 0), `mirror${deg ? ` ${deg > 0 ? '+' : ''}${deg}°` : ''}`)
        if (hit) return hit
      }
    }
    // Pull in toward the pivot, widening the FOV so the subject keeps its size
    const fullDist = authored.pos.distanceTo(req.pivot)
    for (const t of PULL_STEPS) {
      if (fullDist * t < MIN_PULL_DIST) break
      const hit = tryPose(this.pull(authored, req.pivot, t), `pull-in ${Math.round(t * 100)}%`)
      if (hit) return hit
    }

    const fb = fallback as { pose: ShotPose; hide: string[]; reason: string } | null
    if (fb) return { pose: fb.pose, status: 'hidden', hide: fb.hide, reason: `${fb.reason} + hide ${fb.hide.join(', ')}` }
    return { pose: authored, status: 'blocked', hide: [], reason: 'no clear pose' }
  }

  /** Rotate pose (camera and look-at) around the pivot's vertical axis, optionally raising the camera. */
  private orbit(pose: ShotPose, pivot: THREE.Vector3, deg: number, rise: number): ShotPose {
    const rad = THREE.MathUtils.degToRad(deg)
    const pos = pose.pos.clone().sub(pivot).applyAxisAngle(UP, rad).add(pivot)
    const lookAt = pose.lookAt.clone().sub(pivot).applyAxisAngle(UP, rad).add(pivot)
    pos.y += rise
    return { pos, lookAt, fov: pose.fov }
  }

  /** Reflect the pose across the vertical plane through the pivot that contains `axis`. */
  private mirror(pose: ShotPose, pivot: THREE.Vector3, axis: THREE.Vector3): ShotPose {
    const a = new THREE.Vector3(axis.x, 0, axis.z).normalize()
    const reflect = (p: THREE.Vector3): THREE.Vector3 => {
      const v = p.clone().sub(pivot)
      const y = v.y
      v.y = 0
      const along = a.clone().multiplyScalar(v.dot(a))
      const out = along.multiplyScalar(2).sub(v)
      out.y = y
      return out.add(pivot)
    }
    return { pos: reflect(pose.pos), lookAt: reflect(pose.lookAt), fov: pose.fov }
  }

  /** Move camera and look-at offset to `t` × their distance from the pivot; widen the FOV to match. */
  private pull(pose: ShotPose, pivot: THREE.Vector3, t: number): ShotPose {
    const pos = pose.pos.clone().sub(pivot).multiplyScalar(t).add(pivot)
    const lookAt = pose.lookAt.clone().sub(pivot).multiplyScalar(t).add(pivot)
    return { pos, lookAt, fov: widenFov(pose.fov, t) }
  }

  // ==========================================================================
  // HIDING
  // ==========================================================================

  /** Replace the set of hidden actors (restores any no longer listed). */
  setHidden(ids: Iterable<string>): void {
    const want = new Set(this.enabled ? ids : [])
    for (const id of [...this.hidden.keys()]) {
      if (!want.has(id)) this.restore(id)
    }
    this.addHidden(want)
  }

  /** Hide more actors without restoring the current ones. */
  addHidden(ids: Iterable<string>): void {
    if (!this.enabled) return
    const wanted = new Set(ids)
    if (wanted.size === 0) return
    for (const actor of this.getActors()) {
      if (!wanted.has(actor.id) || this.hidden.has(actor.id)) continue
      const saved = new Map<THREE.Object3D, number>()
      actor.object.traverse(o => {
        saved.set(o, o.layers.mask)
        o.layers.set(HIDDEN_LAYER)
      })
      this.hidden.set(actor.id, saved)
    }
  }

  /** Show every hidden actor again. */
  clearHidden(): void {
    for (const id of [...this.hidden.keys()]) this.restore(id)
  }

  getHiddenIds(): string[] {
    return [...this.hidden.keys()]
  }

  private restore(id: string): void {
    const saved = this.hidden.get(id)
    if (!saved) return
    for (const [o, mask] of saved) o.layers.mask = mask
    this.hidden.delete(id)
  }
}

function clonePose(p: ShotPose): ShotPose {
  return { pos: p.pos.clone(), lookAt: p.lookAt.clone(), fov: p.fov }
}
