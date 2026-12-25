/**
 * The rig types: each turns the player's position into a directed camera pose.
 * Azimuths follow CameraManager's orbit yaw: the camera sits at
 * player + (sin az, ·, cos az)·d and looks the opposite way.
 */
import * as THREE from 'three'
import type { CameraPose, SpiralRigDef, TrackRigDef, Vec2 } from './CameraRigTypes'

const DEG = Math.PI / 180

export const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))
/** Frame-rate independent easing factor. */
export const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt)

/** Map angle (0 = +x, 90° = −z) of a point around a centre. */
const mapAngle = (p: THREE.Vector3, c: Vec2): number => Math.atan2(-(p.z - c[1]), p.x - c[0])
/** Camera azimuth that looks along a map angle. */
const azimuthLooking = (angle: number): number => Math.atan2(-Math.cos(angle), Math.sin(angle))

/** How far a ray from the player toward the camera gets before the level blocks it. */
export type ClearDistance = (from: THREE.Vector3, dir: THREE.Vector3, max: number) => number

export interface CameraRig {
  /** `snap` skips all easing (teleports, mode changes). */
  update(feet: THREE.Vector3, dt: number, snap: boolean, out: CameraPose): void
  /** Settled camera azimuth, before easing: the basis for movement and aiming. */
  readonly azimuth: number
  /** Changes when the view changes direction in one step (not while circling). */
  readonly viewKey: string
  /** Whether walls may pull the camera in. */
  readonly pullIn: boolean
}

/** Tried in order when a wall leaves no room behind the player. */
const DETOURS = [0, 25, -25, 50, -50, 75, -75].map(d => d * DEG)
const MIN_ROOM = 3
/** Degrees past a side's corner before the next side takes over. */
const SIDE_MARGIN = 6 * DEG
/** Furthest the framing leans toward the goal (m). */
const GOAL_LEAN = 1.3

export class TrackRig implements CameraRig {
  readonly pullIn = true
  azimuth = 0
  private side: number | null = null
  private detour = 0
  private detourTimer = 0
  private easedAzimuth = 0
  private readonly focus = new THREE.Vector3()
  private readonly lean = new THREE.Vector3()
  private readonly _v = new THREE.Vector3()
  private readonly _dir = new THREE.Vector3()

  constructor(private readonly def: TrackRigDef, private readonly clear: ClearDistance) {}

  get viewKey(): string {
    return `${this.side}|${this.detour.toFixed(2)}`
  }

  update(feet: THREE.Vector3, dt: number, snap: boolean, out: CameraPose): void {
    const d = this.def
    if (snap) { this.side = null; this.detour = 0; this.detourTimer = 0 }
    const heading = this.heading(feet)

    this.detourTimer -= dt
    if (this.detourTimer <= 0) {
      this.detourTimer = 0.2
      this.pickDetour(feet, heading)
    }
    this.azimuth = wrapAngle(heading + this.detour)

    this._v.set(0, 0, 0)
    if (d.goal) {
      this._v.set(d.goal[0] - feet.x, 0, d.goal[2] - feet.z).multiplyScalar(0.25).clampLength(0, GOAL_LEAN)
    }
    if (snap) {
      this.easedAzimuth = this.azimuth
      this.focus.copy(feet)
      this.lean.copy(this._v)
    } else {
      this.easedAzimuth += wrapAngle(this.azimuth - this.easedAzimuth) * ease(3.5, dt)
      this.focus.lerp(feet, ease(9, dt))
      this.lean.lerp(this._v, ease(3, dt))
    }

    out.pos.set(Math.sin(this.easedAzimuth) * d.distance, d.height, Math.cos(this.easedAzimuth) * d.distance).add(this.focus)
    out.look.copy(this.focus).add(this.lean)
    out.look.y += d.lookHeight
    out.fov = d.fov
  }

  /** Azimuth for the player's side of the room. */
  private heading(feet: THREE.Vector3): number {
    const a = this.def.around
    if (!a) return azimuthLooking((this.def.heading ?? 0) * DEG)
    const angle = mapAngle(feet, a.center)
    if (this.side === null || Math.abs(wrapAngle(angle - this.side * 90 * DEG)) > 45 * DEG + SIDE_MARGIN) {
      this.side = (Math.round(angle / (90 * DEG)) + 4) % 4
    }
    const here = this.side * 90 * DEG
    const toGoal = wrapAngle(a.goalAngle * DEG - here)
    // On the goal side, and exactly opposite it, look the way the stairs climb.
    const turn = toGoal < -0.01 && toGoal > -Math.PI + 0.01 ? -1 : 1
    return azimuthLooking(here + turn * 90 * DEG)
  }

  private pickDetour(feet: THREE.Vector3, heading: number): void {
    const room = (offset: number): number => {
      const az = heading + offset
      const d = this.def
      this._v.copy(feet).setY(feet.y + d.lookHeight)
      this._dir.set(Math.sin(az) * d.distance, d.height - d.lookHeight, Math.cos(az) * d.distance)
      const full = this._dir.length()
      return this.clear(this._v, this._dir.normalize(), full)
    }
    // Going back to the straight view needs a little extra room, so it doesn't flicker.
    if (this.detour !== 0) {
      if (room(0) >= MIN_ROOM + 0.6) { this.detour = 0; return }
      if (room(this.detour) >= MIN_ROOM) return
    }
    let best = 0
    let bestRoom = -1
    for (const o of DETOURS) {
      const r = room(o)
      if (r >= MIN_ROOM) { this.detour = o; return }
      if (r > bestRoom) { bestRoom = r; best = o }
    }
    this.detour = best
  }
}

/**
 * Feet height relative to a slab's underside where the camera passes it. Each
 * direction starts early, so the player is behind the slab as briefly as possible.
 */
const PASS_UP = -1.4
const PASS_DOWN = 0
/** Climb or descent (m) that counts as a direction: no flicker when turning around. */
const TREND = 0.4
/** Balustrade around the stairwell the camera has to see over (m). */
const RAIL = 1
/** Most the camera rises above a floor to do so (m). */
const MAX_RISE = 4.8
const PASS_SECONDS = 0.45

export class SpiralRig implements CameraRig {
  // The pillar can never block an outside view, and slabs are passed on purpose.
  readonly pullIn = false
  readonly viewKey = 'spiral'
  azimuth = 0
  /** Number of slabs the camera is above. */
  private level = 0
  private easedAzimuth = 0
  private easedY = 0
  /** Trails the feet by up to TREND: which way the player is heading. */
  private trailY = 0
  /** Slab pass in progress: height left to cover, and progress 0..1. */
  private passGap = 0
  private passT = 1
  private easedFeetY = 0

  constructor(private readonly def: SpiralRigDef) {}

  update(feet: THREE.Vector3, dt: number, snap: boolean, out: CameraPose): void {
    const d = this.def
    const slabs = d.slabs ?? []
    this.azimuth = Math.atan2(feet.x - d.center[0], feet.z - d.center[1])

    this.trailY = snap ? feet.y : THREE.MathUtils.clamp(this.trailY, feet.y - TREND, feet.y + TREND)
    const rising = feet.y - this.trailY >= TREND - 1e-6
    const falling = this.trailY - feet.y >= TREND - 1e-6
    if (snap) this.level = slabs.filter(slab => feet.y > slab[0] + (PASS_UP + PASS_DOWN) / 2).length
    const wasLevel = this.level
    while (rising && this.level < slabs.length && feet.y > slabs[this.level][0] + PASS_UP) this.level++
    while (falling && this.level > 0 && feet.y < slabs[this.level - 1][0] + PASS_DOWN) this.level--

    let y = feet.y + d.height
    if (this.level > 0) {
      // Just through a slab: high enough to see the player's chest over the
      // balustrade at the well's edge, settling as they come up.
      const top = slabs[this.level - 1][1]
      const r = Math.hypot(feet.x - d.center[0], feet.z - d.center[1])
      const edge = THREE.MathUtils.clamp(((d.well ?? r + 1) - r) / (d.radius - r), 0.2, 0.8)
      const chest = feet.y + d.lookHeight - top
      y = Math.max(y, top + THREE.MathUtils.clamp((RAIL - (1 - edge) * chest) / edge, d.height, MAX_RISE))
    }
    if (this.level < slabs.length) y = Math.min(y, slabs[this.level][0] - 0.45)

    if (!snap && this.level !== wasLevel) { this.passGap = this.easedY - y; this.passT = 0 }

    if (snap) {
      this.passT = 1
      this.easedAzimuth = this.azimuth
      this.easedY = y
      this.easedFeetY = feet.y
    } else {
      this.easedAzimuth += wrapAngle(this.azimuth - this.easedAzimuth) * ease(9, dt)
      if (this.passT < 1) {
        this.passT = Math.min(1, this.passT + dt / PASS_SECONDS)
        this.easedY = y + this.passGap * (1 - THREE.MathUtils.smoothstep(this.passT, 0, 1))
      } else {
        this.easedY += (y - this.easedY) * ease(6, dt)
      }
      this.easedFeetY += (feet.y - this.easedFeetY) * ease(10, dt)
    }

    const s = Math.sin(this.easedAzimuth)
    const c = Math.cos(this.easedAzimuth)
    out.pos.set(d.center[0] + s * d.radius, this.easedY, d.center[1] + c * d.radius)
    // Straight at the pillar, at the player's distance from it.
    const r = Math.hypot(feet.x - d.center[0], feet.z - d.center[1])
    out.look.set(d.center[0] + s * r, this.easedFeetY + d.lookHeight, d.center[1] + c * r)
    out.fov = d.fov
  }
}
