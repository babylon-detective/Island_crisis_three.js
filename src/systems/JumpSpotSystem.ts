import * as THREE from 'three'
import type { PlayerController } from './PlayerController'
import type { InputTraceSource } from './InputTrace'

// ============================================================================
// JUMP SPOTS
// There is no auto-jump: the player jumps only at marked spots (ledges, gaps),
// listed in src/config/jump-spots.json. Standing in a spot's take-off zone and
// roughly facing its landing shows a JUMP word; confirm (K / gamepad A / left
// click, the last link of PlayerController's confirm chain) or tapping the word
// launches a ballistic arc that lands on the spot's landing point.
// ============================================================================

export interface JumpSpotDef {
  id: string
  /** Take-off point (feet); y null = ground. */
  from: [number, number | null, number]
  /** Landing point (feet); y null = ground. */
  to: [number, number | null, number]
  /** Take-off zone radius (m). */
  radius?: number
  /** Max angle (deg) between facing and the jump direction. */
  facing?: number
  /** Arc height above the higher end (m). */
  apex?: number
}

interface JumpSpot {
  id: string
  from: THREE.Vector3
  to: THREE.Vector3
  radius: number
  cosFacing: number
  apex: number
}

export interface JumpSpotDeps {
  player: PlayerController
  scene: THREE.Scene
  /** Ground height under (x, z) probing down from probeY (-Infinity when none). */
  groundAt: (x: number, z: number, probeY: number) => number
  /** True while the field is free (no battle, dialogue, menu, picker, pause). */
  isFieldFree: () => boolean
}

const DEFAULT_RADIUS = 1.0
const DEFAULT_FACING = 75
const DEFAULT_APEX = 1.0
/** Vertical tolerance between the feet and a spot's take-off point (m). */
const HEIGHT_TOLERANCE = 1.2

export class JumpSpotSystem {
  private spots: JumpSpot[] = []
  private active: JumpSpot | null = null
  private promptEl: HTMLButtonElement | null = null
  private debugGroup: THREE.Group | null = null
  private deps: JumpSpotDeps
  private _feet = new THREE.Vector3()

  constructor(defs: JumpSpotDef[], deps: JumpSpotDeps) {
    this.deps = deps
    for (const d of defs) this.addSpot(d)
    this.buildPrompt()
    console.log(`🦘 Jump spots: ${this.spots.length}`)
  }

  addSpot(def: JumpSpotDef): void {
    const resolve = ([x, y, z]: [number, number | null, number]): THREE.Vector3 => {
      if (typeof y === 'number') return new THREE.Vector3(x, y, z)
      const g = this.deps.groundAt(x, z, 200)
      return new THREE.Vector3(x, Number.isFinite(g) ? g : 0, z)
    }
    this.spots = this.spots.filter(s => s.id !== def.id)
    this.spots.push({
      id: def.id,
      from: resolve(def.from),
      to: resolve(def.to),
      radius: def.radius ?? DEFAULT_RADIUS,
      cosFacing: Math.cos(THREE.MathUtils.degToRad(def.facing ?? DEFAULT_FACING)),
      apex: def.apex ?? DEFAULT_APEX,
    })
    if (this.debugGroup) this.setDebugVisible(true)
  }

  getSpots(): ReadonlyArray<{ id: string; from: THREE.Vector3; to: THREE.Vector3 }> {
    return this.spots
  }

  /** The spot the player can jump from right now, if any. */
  getActiveSpotId(): string | null {
    return this.active?.id ?? null
  }

  // ==========================================================================
  // PER FRAME
  // ==========================================================================

  update(): void {
    this.active = this.findActive()
    if (this.promptEl) this.promptEl.style.display = this.active ? 'block' : 'none'
  }

  private findActive(): JumpSpot | null {
    const p = this.deps.player
    if (!this.deps.isFieldFree() || !p.isOnGround() || p.isSwimming() || p.isJumpFlightActive()) return null
    const pos = p.getPosition()
    this._feet.set(pos.x, pos.y - p.getConfig().height * 0.5, pos.z)
    const yaw = p.getFacingYaw()
    const fx = Math.sin(yaw)
    const fz = Math.cos(yaw)
    let best: JumpSpot | null = null
    let bestD = Infinity
    for (const s of this.spots) {
      const dx = this._feet.x - s.from.x
      const dz = this._feet.z - s.from.z
      const d = Math.hypot(dx, dz)
      if (d > s.radius || Math.abs(this._feet.y - s.from.y) > HEIGHT_TOLERANCE) continue
      const jx = s.to.x - s.from.x
      const jz = s.to.z - s.from.z
      const jl = Math.hypot(jx, jz)
      if (jl > 1e-3 && (fx * jx + fz * jz) / jl < s.cosFacing) continue
      if (d < bestD) { best = s; bestD = d }
    }
    return best
  }

  // ==========================================================================
  // INPUT
  // ==========================================================================

  /** Confirm chain hook (PlayerController): jump when a spot is active. */
  handleActionButton(_source?: InputTraceSource): boolean {
    return this.jump()
  }

  private jump(): boolean {
    const spot = this.active ?? this.findActive()
    if (!spot) return false
    const ok = this.deps.player.launchTo(spot.to, spot.apex)
    if (ok) {
      this.active = null
      if (this.promptEl) this.promptEl.style.display = 'none'
    }
    return ok
  }

  private buildPrompt(): void {
    if (typeof document === 'undefined') return
    const el = document.createElement('button')
    el.id = 'jump-spot-prompt'
    el.textContent = 'JUMP'
    el.style.cssText =
      'position:fixed;left:50%;bottom:calc(30% + env(safe-area-inset-bottom));transform:translateX(-50%);' +
      'display:none;z-index:9900;padding:12px 30px;min-width:120px;min-height:48px;' +
      'background:rgba(0,0,0,0.6);border:2px solid #ffd866;border-radius:24px;color:#ffd866;' +
      'font-family:"Courier New",monospace;font-size:20px;font-weight:bold;letter-spacing:4px;' +
      'text-shadow:0 2px 8px rgba(0,0,0,0.9);cursor:pointer;pointer-events:auto;' +
      'touch-action:manipulation;-webkit-tap-highlight-color:transparent;'
    // Tap / click the word itself (stops the canvas click from also confirming)
    const fire = (e: Event) => { e.preventDefault(); e.stopPropagation(); this.jump() }
    el.addEventListener('pointerdown', fire)
    el.addEventListener('mousedown', e => e.stopPropagation())
    document.body.appendChild(el)
    this.promptEl = el
  }

  // ==========================================================================
  // AUTHORING / DEBUG
  // ==========================================================================

  /**
   * JSON for a new spot taking off where the player stands, landing `distance`
   * metres ahead along their facing (y snapped to the ground there).
   */
  captureHere(distance = 3): JumpSpotDef {
    const p = this.deps.player
    const pos = p.getPosition()
    const feetY = pos.y - p.getConfig().height * 0.5
    const yaw = p.getFacingYaw()
    const tx = pos.x + Math.sin(yaw) * distance
    const tz = pos.z + Math.cos(yaw) * distance
    const r = (v: number) => Math.round(v * 100) / 100
    return {
      id: `spot-${Date.now().toString(36)}`,
      from: [r(pos.x), r(feetY), r(pos.z)],
      to: [r(tx), null, r(tz)],
      radius: DEFAULT_RADIUS,
      facing: DEFAULT_FACING,
      apex: DEFAULT_APEX,
    }
  }

  /** Draw every spot: a ring at take-off, an arc to the landing point. */
  setDebugVisible(on: boolean): void {
    if (this.debugGroup) {
      this.deps.scene.remove(this.debugGroup)
      this.debugGroup.traverse(o => { if (o instanceof THREE.Mesh || o instanceof THREE.Line) o.geometry.dispose() })
      this.debugGroup = null
    }
    if (!on) return
    const group = new THREE.Group()
    group.name = 'JumpSpotsDebug'
    const mat = new THREE.LineBasicMaterial({ color: 0xffd866, depthTest: false })
    for (const s of this.spots) {
      const ring = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(
          Array.from({ length: 32 }, (_, i) => {
            const a = (i / 32) * Math.PI * 2
            return new THREE.Vector3(s.from.x + Math.cos(a) * s.radius, s.from.y + 0.05, s.from.z + Math.sin(a) * s.radius)
          }),
        ),
        mat,
      )
      const peak = Math.max(s.from.y, s.to.y) + s.apex
      const curve = new THREE.QuadraticBezierCurve3(
        s.from.clone(),
        new THREE.Vector3((s.from.x + s.to.x) / 2, 2 * peak - (s.from.y + s.to.y) / 2, (s.from.z + s.to.z) / 2),
        s.to.clone(),
      )
      const arc = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(24)), mat)
      ring.renderOrder = arc.renderOrder = 999
      group.add(ring, arc)
    }
    this.deps.scene.add(group)
    this.debugGroup = group
  }

  dispose(): void {
    this.setDebugVisible(false)
    this.promptEl?.remove()
    this.promptEl = null
  }
}
