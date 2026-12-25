/**
 * CameraRigSystem — tells indoors from outdoors and runs the directed indoor
 * cameras. CameraManager's third-person mode asks it for a pose every frame:
 *
 *   outdoors  the free field orbit, passed through untouched
 *   indoors   the rig of the zone the player stands in, plus a small look nudge
 *
 * Every change (zone, indoors ↔ outdoors) blends around the player. Zones are
 * data: src/config/camera-rigs.json. See docs/CAMERA_RIGS.md.
 */
import * as THREE from 'three'
import { SpiralRig, TrackRig, ease, wrapAngle, type CameraRig, type ClearDistance } from './CameraRigs'
import type { CameraPose, CameraSpaceDef, CameraZoneDef, PlayerSpace, ZoneShape } from './CameraRigTypes'

interface Zone {
  def: CameraZoneDef
  space: CameraSpaceDef
  rig: CameraRig
  priority: number
}

/** Pose relative to the player, so blends swing around them, never through them. */
interface RelativePose { azimuth: number; dist: number; height: number; look: THREE.Vector3; fov: number }

/** Tunable from the debug editor. */
export const CAMERA_RIG_SETTINGS = {
  enabled: true,
  blendSeconds: 0.8,
  /** Look input indoors: limits (degrees), and how it returns to centre. */
  nudgeYaw: 20,
  nudgePitch: 10,
  nudgeHold: 0.35,
  nudgeReturn: 3,
  /** Extra metres before a zone lets go of the player. */
  margin: 0.4,
}

const OUTDOOR: PlayerSpace = { kind: 'outdoor' }
const DEG = Math.PI / 180
/** Moving further than this in one frame is a teleport: cut instead of blending. */
const TELEPORT = 3
/** Input turned further than this counts as a new direction. */
const NEW_DIRECTION = 35 * DEG

function contains(shape: ZoneShape, p: THREE.Vector3, margin: number): boolean {
  if (shape.type === 'box') {
    const { min, max } = shape
    return p.x > min[0] - margin && p.x < max[0] + margin
      && p.y > min[1] - margin && p.y < max[1] + margin
      && p.z > min[2] - margin && p.z < max[2] + margin
  }
  return p.y > shape.y[0] - margin && p.y < shape.y[1] + margin
    && Math.hypot(p.x - shape.center[0], p.z - shape.center[1]) < shape.radius + margin
}

export class CameraRigSystem {
  private zones: Zone[] = []
  private zone: Zone | null = null
  private space: PlayerSpace = OUTDOOR
  private readonly listeners = new Set<(space: PlayerSpace) => void>()

  private readonly lastFeet = new THREE.Vector3(NaN, NaN, NaN)
  private snapNext = true
  private blendFrom: RelativePose | null = null
  private blendT = 1
  private last: RelativePose | null = null

  private nudge = { yaw: 0, pitch: 0, idle: 0 }
  /** Eased 0..1 share of the full distance the walls allow. */
  private pull = 1

  // Movement basis
  private viewKey = 'field'
  private forwardAzimuth = 0
  /** Kept while a direction is held across a view change. */
  private heldOffset = 0
  private heldInput: number | null = null

  private debug: THREE.Group | null = null
  private readonly pose: CameraPose = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 60 }
  private readonly _v = new THREE.Vector3()
  private readonly _dir = new THREE.Vector3()

  constructor(spaces: CameraSpaceDef[], private readonly clear: ClearDistance) {
    for (const space of spaces) for (const def of space.zones) this.addZone(space, def)
  }

  addZone(space: CameraSpaceDef, def: CameraZoneDef): void {
    const rig = def.rig.type === 'spiral' ? new SpiralRig(def.rig) : new TrackRig(def.rig, this.clear)
    this.zones.push({ def, space, rig, priority: def.priority ?? 0 })
    this.zones.sort((a, b) => b.priority - a.priority)
  }

  // ── Indoors / outdoors ───────────────────────────────────────────────────

  getSpace(): PlayerSpace { return this.space }
  isIndoors(): boolean { return this.space.kind === 'indoor' }

  /** Called on every change of zone, and between indoors and outdoors. */
  onSpaceChange(listener: (space: PlayerSpace) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** True while a rig (not the field orbit) drives the camera. */
  get active(): boolean { return this.zone !== null }

  /** Camera azimuth the current view settles on, including the look nudge. */
  get azimuth(): number { return (this.zone?.rig.azimuth ?? 0) + this.nudge.yaw }
  /** The nudge is easing back by itself: not the player looking around. */
  get recentering(): boolean {
    return this.active && this.nudge.idle > CAMERA_RIG_SETTINGS.nudgeHold && Math.abs(this.nudge.yaw) > 1e-3
  }

  /** Cut to the right view on the next update (mode changes, loads). */
  snap(): void { this.snapNext = true }

  /** Look input in radians, same signs as the field orbit yaw / pitch. */
  look(yaw: number, pitch: number): void {
    const s = CAMERA_RIG_SETTINGS
    if (Math.abs(yaw) + Math.abs(pitch) < 1e-6) return
    this.nudge.yaw = THREE.MathUtils.clamp(this.nudge.yaw + yaw, -s.nudgeYaw * DEG, s.nudgeYaw * DEG)
    this.nudge.pitch = THREE.MathUtils.clamp(this.nudge.pitch + pitch, -s.nudgePitch * DEG, s.nudgePitch * DEG)
    this.nudge.idle = 0
  }

  // ── Per frame ────────────────────────────────────────────────────────────

  /**
   * Find the player's zone. Returns the azimuth the field orbit should take over
   * with when the player has just left the last zone, else null.
   */
  updateZone(feet: THREE.Vector3): number | null {
    if (!(this.lastFeet.distanceTo(feet) < TELEPORT)) this.snapNext = true
    this.lastFeet.copy(feet)

    const next = this.findZone(feet)
    if (next === this.zone) return null
    const leaving = this.zone !== null && next === null ? wrapAngle(this.azimuth) : null
    this.zone = next
    this.space = next
      ? {
          kind: 'indoor', spaceId: next.space.id, spaceLabel: next.space.label, spaceKind: next.space.kind,
          zoneId: next.def.id, zoneLabel: next.def.label,
        }
      : OUTDOOR
    if (!next) this.nudge = { yaw: 0, pitch: 0, idle: 0 }
    this.blendFrom = this.last
    this.blendT = this.last ? 0 : 1
    next?.rig.update(feet, 0, true, this.pose)
    for (const l of this.listeners) l(this.space)
    return this.snapNext ? null : leaving
  }

  /** The final pose: rig or field, blended, nudged and kept out of walls. */
  compose(feet: THREE.Vector3, dt: number, field: CameraPose | null): CameraPose {
    const snap = this.snapNext
    this.snapNext = false
    const out = this.pose
    if (this.zone) this.zone.rig.update(feet, dt, snap, out)
    else if (field) { out.pos.copy(field.pos); out.look.copy(field.look); out.fov = field.fov }

    if (snap) {
      this.blendT = 1
      this.pull = 1
      this.nudge = { yaw: 0, pitch: 0, idle: 0 }
    }
    const pose = this.toRelative(out, feet)
    if (this.zone) this.applyNudge(pose, dt)

    if (this.blendT < 1 && this.blendFrom) {
      this.blendT = Math.min(1, this.blendT + dt / Math.max(0.01, CAMERA_RIG_SETTINGS.blendSeconds))
      const k = this.blendT * this.blendT * (3 - 2 * this.blendT)
      const from = this.blendFrom
      pose.azimuth = from.azimuth + wrapAngle(pose.azimuth - from.azimuth) * k
      pose.dist = THREE.MathUtils.lerp(from.dist, pose.dist, k)
      pose.height = THREE.MathUtils.lerp(from.height, pose.height, k)
      pose.look.lerpVectors(from.look, pose.look, k)
      pose.fov = THREE.MathUtils.lerp(from.fov, pose.fov, k)
    }

    this.last = { ...pose, look: pose.look.clone() }
    if (this.zone || this.blendT < 1) {
      out.pos.set(Math.sin(pose.azimuth) * pose.dist, pose.height, Math.cos(pose.azimuth) * pose.dist).add(feet)
      out.look.copy(pose.look).add(feet)
      out.fov = pose.fov
      this.keepOutOfWalls(feet, out, dt, snap)
    }
    return out
  }

  // ── Movement basis ───────────────────────────────────────────────────────

  /**
   * The world direction "up" on the stick / W means, written to `out`.
   * `x`, `y` is the movement input (right, up). A direction held across a view
   * change keeps its meaning until it is released or clearly changed; on the
   * spiral it keeps following the stairs.
   */
  getMoveForward(out: THREE.Vector3, x: number, y: number, camera: THREE.Camera, fieldAzimuth: number): THREE.Vector3 {
    const free = !this.zone && this.blendT >= 1
    camera.getWorldDirection(out).setY(0).normalize()
    const cameraAzimuth = Math.atan2(-out.x, -out.z)
    const frame = this.zone ? this.zone.rig.azimuth : free ? cameraAzimuth : fieldAzimuth
    const key = this.zone ? `${this.zone.space.id}/${this.zone.def.id}/${this.zone.rig.viewKey}` : 'field'

    const input = Math.hypot(x, y) > 1e-3 ? Math.atan2(x, y) : null
    const holding = input !== null && this.heldInput !== null && Math.abs(wrapAngle(input - this.heldInput)) < NEW_DIRECTION
    if (!holding) {
      this.heldOffset = 0
      this.heldInput = input
    } else if (key !== this.viewKey) {
      this.heldOffset = wrapAngle(this.forwardAzimuth - frame)
    }
    this.viewKey = key
    this.forwardAzimuth = frame + this.heldOffset
    return out.set(-Math.sin(this.forwardAzimuth), 0, -Math.cos(this.forwardAzimuth))
  }

  // ── Debug ────────────────────────────────────────────────────────────────

  /** Zone outlines: cyan rooms, orange spirals. */
  showZones(scene: THREE.Scene, on: boolean): void {
    if (this.debug) {
      scene.remove(this.debug)
      this.debug.traverse(o => {
        if (o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose() }
      })
      this.debug = null
    }
    if (!on) return
    this.debug = new THREE.Group()
    for (const { def } of this.zones) {
      const s = def.shape
      const solid = s.type === 'box'
        ? new THREE.BoxGeometry(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2])
          .translate((s.min[0] + s.max[0]) / 2, (s.min[1] + s.max[1]) / 2, (s.min[2] + s.max[2]) / 2)
        : new THREE.CylinderGeometry(s.radius, s.radius, s.y[1] - s.y[0], 24)
          .translate(s.center[0], (s.y[0] + s.y[1]) / 2, s.center[1])
      const lines = new THREE.LineSegments(
        new THREE.EdgesGeometry(solid),
        new THREE.LineBasicMaterial({ color: def.rig.type === 'spiral' ? 0xff9a3c : 0x3ce0ff, depthTest: false }),
      )
      solid.dispose()
      this.debug.add(lines)
    }
    scene.add(this.debug)
  }

  /** A ready-to-edit zone around the player, for camera-rigs.json. */
  captureZone(feet: THREE.Vector3, azimuth: number, size: number): CameraZoneDef {
    const r = (n: number) => Math.round(n * 100) / 100
    const h = size / 2
    return {
      id: 'new-zone', label: 'New zone',
      shape: { type: 'box', min: [r(feet.x - h), r(feet.y - 0.5), r(feet.z - h)], max: [r(feet.x + h), r(feet.y + 4), r(feet.z + h)] },
      rig: {
        type: 'track', heading: (Math.round(Math.atan2(Math.cos(azimuth), -Math.sin(azimuth)) / DEG) + 360) % 360,
        distance: 5.8, height: 2.4, lookHeight: 1.2, fov: 58,
      },
    }
  }

  getZoneDefs(): CameraZoneDef[] { return this.zones.map(z => z.def) }

  // ── Internals ────────────────────────────────────────────────────────────

  private findZone(p: THREE.Vector3): Zone | null {
    if (!CAMERA_RIG_SETTINGS.enabled) return null
    // Sorted by priority; the current zone keeps the player a little past its edge.
    for (const z of this.zones) {
      if (contains(z.def.shape, p, z === this.zone ? CAMERA_RIG_SETTINGS.margin : 0)) return z
    }
    return null
  }

  private applyNudge(pose: RelativePose, dt: number): void {
    const s = CAMERA_RIG_SETTINGS
    const n = this.nudge
    n.idle += dt
    if (n.idle > s.nudgeHold) {
      const k = ease(s.nudgeReturn, dt)
      n.yaw -= n.yaw * k
      n.pitch -= n.pitch * k
      if (Math.abs(n.yaw) < 1e-3) n.yaw = 0
    }
    pose.azimuth += n.yaw
    pose.height = Math.max(0.4, pose.height + Math.sin(n.pitch) * pose.dist)
  }

  private toRelative(p: CameraPose, feet: THREE.Vector3): RelativePose {
    const x = p.pos.x - feet.x
    const z = p.pos.z - feet.z
    return {
      azimuth: Math.atan2(x, z), dist: Math.hypot(x, z), height: p.pos.y - feet.y,
      look: p.look.clone().sub(feet), fov: p.fov,
    }
  }

  private keepOutOfWalls(feet: THREE.Vector3, out: CameraPose, dt: number, snap: boolean): void {
    let allowed = 1
    if (!this.zone || this.zone.rig.pullIn) {
      this._v.copy(feet).setY(feet.y + 1.3)
      this._dir.subVectors(out.pos, this._v)
      const full = this._dir.length()
      if (full > 0.01) allowed = this.clear(this._v, this._dir.divideScalar(full), full) / full
    }
    // In quickly so a wall never fills the view, back out gently.
    this.pull = snap ? allowed : this.pull + (allowed - this.pull) * ease(allowed < this.pull ? 16 : 3, dt)
    if (this.pull < 0.999) {
      this._v.copy(feet).setY(feet.y + 1.3)
      out.pos.lerpVectors(this._v, out.pos, this.pull)
    }
  }
}
