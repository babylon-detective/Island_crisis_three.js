/**
 * AbilityCastPresenter — one choreography for casting, shared by both loops.
 *
 *   spell  (non-physical abilities, battle + field)
 *     spell_enter ─ charge aura ("concentrating")
 *     spell_idle  ─ hold while the aura peaks
 *     spell_shoot ─ release: projectile / beam / area ring / self glow
 *                   (layered elemental spells play their own timeline instead)
 *     impact      ─ burst / heal sparkles / ground ring  → onImpact()
 *     spell_exit → idle                                  → onDone()
 *   shot   (ranged weapon ATK)   pistol_aim → pistol_shoot + tracer → impact
 *   item   (item use)            interact + sparkle at the "use" beat
 *
 * The caster never moves. Timing runs on the game-loop clock (update(dt)), so
 * pause freezes it; skip() fires every remaining beat immediately (battle
 * rapid-tap skip). Impacts are scheduled beats, not VFX callbacks, so skipping
 * never loses damage/heal resolution.
 */
import * as THREE from 'three'
import type { CharacterAnimationSystem } from '../CharacterAnimationSystem'
import type { AbilityDefinition } from '../abilities/AbilityTypes'
import type { VFXSystem, VFXColors, VFXHandle } from './VFXSystem'
import { getAbilityVFX } from './AbilityVFXTable'
import { spellHitAt } from './spells/SpellEffects'

export interface CastPresenterDeps {
  vfx: VFXSystem
  anim: CharacterAnimationSystem
  /** Disable the locomotion state machine while a cast clip plays. */
  setPlayerAnimLocked(locked: boolean): void
  /** Animated id of the caster (the player). */
  casterId?: string
}

export interface SpellRequest {
  /** Animated id of the caster (default: the player). Party allies pass their NPC id. */
  casterId?: string
  def: AbilityDefinition
  loop: 'battle' | 'field'
  /** Caster feet position. */
  casterPos: THREE.Vector3
  /** Caster facing (unit XZ) — used to start projectiles in front of the hands. */
  facing?: THREE.Vector3
  /** Impact points (chest height). Empty → the effect lands on the caster. */
  targets: THREE.Vector3[]
  /** How far each target point sits above the ground (default 1). */
  targetHeight?: number
  /** Ground under the caster, when `casterPos` is the body centre instead. */
  casterGroundY?: number
  /** Fires at the release beat (battle uses it for the camera cut). */
  onRelease?: () => void
  onImpact: () => void
  onDone?: () => void
}

export interface ShotRequest {
  casterId?: string
  casterPos: THREE.Vector3
  facing?: THREE.Vector3
  target: THREE.Vector3
  colors?: VFXColors
  onImpact: () => void
  onDone?: () => void
}

export interface ItemUseRequest {
  casterId?: string
  casterPos: THREE.Vector3
  colors?: VFXColors
  onUse: () => void
  onDone?: () => void
}

interface Beat { at: number; fn: () => void; fired: boolean }

/** Seconds — tunable from the debug panel through `timings`. */
export const CAST_TIMINGS = {
  concentrate: 0.5,   // spell_enter → spell_idle
  hold: 0.35,         // spell_idle before release
  travel: 0.35,       // projectile flight
  beamLand: 0.2,
  areaLand: 0.3,
  selfLand: 0.15,
  recover: 0.35,      // impact → spell_exit
  exit: 0.3,          // spell_exit → idle / done
  shotAim: 0.25,
  shotTravel: 0.18,
  itemUse: 0.45,
  itemDone: 0.45,
}

const SHOT_COLORS: VFXColors = { color: 0xffc46b, color2: 0xffffff }
const ITEM_COLORS: VFXColors = { color: 0x7dffb0, color2: 0xfffbe0 }

export class AbilityCastPresenter {
  private deps: CastPresenterDeps
  private beats: Beat[] = []
  private clock = 0
  private onDone: (() => void) | null = null
  private active = false
  /** Layered spell effects started by this presenter. */
  private spellHandles: VFXHandle[] = []
  /** skip() is firing the remaining beats at once: don't start long effects. */
  private skipping = false
  readonly timings = CAST_TIMINGS

  constructor(deps: CastPresenterDeps) {
    this.deps = deps
  }

  get busy(): boolean { return this.active }

  /** Caster of the running timeline (per request; defaults to the player). */
  private currentCaster: string | null = null
  private get casterId(): string { return this.currentCaster ?? this.deps.casterId ?? 'player' }
  private get casterIsPlayer(): boolean { return this.casterId === (this.deps.casterId ?? 'player') }

  // ── Choreographies ───────────────────────────────────────────────────────

  presentSpell(req: SpellRequest): void {
    this.begin(req.onDone, req.casterId)
    const t = this.timings
    const vfx = this.deps.vfx
    const recipe = getAbilityVFX(req.def, req.loop)
    const colors = recipe.colors
    const hands = this.handsPosition(req.casterPos, req.facing)
    const releaseAt = t.concentrate + t.hold
    const targets = req.targets.length ? req.targets : []
    const self = recipe.delivery === 'self' || recipe.delivery === 'melee' || targets.length === 0
    const delivery = self ? 'self' : recipe.delivery

    this.anim('spell_enter', 0.15)
    vfx.chargeAura(req.casterPos.clone(), colors, releaseAt + 0.15, recipe.scale)
    this.at(t.concentrate, () => this.anim('spell_idle', 0.2))

    if (recipe.spell && targets.length) {
      const ref = recipe.spell
      const height = req.targetHeight ?? 1
      const from = req.casterPos.clone()
      if (req.casterGroundY !== undefined) from.y = req.casterGroundY
      const spellHands = this.handsPosition(from, req.facing)
      this.at(releaseAt, () => {
        this.anim('spell_shoot', 0.1)
        req.onRelease?.()
        if (this.skipping) return
        this.spellHandles.push(vfx.spells.play(ref, targets.map(p => ({
          hands: spellHands, chest: p.clone(), ground: p.clone().setY(p.y - height),
        }))))
      })
      this.finishSpell(releaseAt + spellHitAt(ref), () => {
        if (this.skipping) for (const p of targets) vfx.impactBurst(p, colors, 0.4, 1.1)
        req.onImpact()
      })
      return
    }

    let land = releaseAt
    this.at(releaseAt, () => {
      this.anim('spell_shoot', 0.1)
      req.onRelease?.()
      switch (delivery) {
        case 'projectile':
          for (const p of targets) vfx.projectile(hands, p, colors, t.travel, undefined, 0.75 * recipe.scale)
          break
        case 'beam':
          for (const p of targets) vfx.beam(hands, p, colors, t.beamLand + 0.4)
          break
        case 'area':
          // Targets are chest-height points; the shockwave runs along the ground beneath them.
          vfx.areaRing(this.centroid(targets, req.casterPos).setY(Math.min(...targets.map(p => p.y)) - 1.0), colors, t.areaLand + 0.5, 3.5 * recipe.scale)
          break
        case 'self':
          vfx.impactBurst(req.casterPos.clone().add(new THREE.Vector3(0, 1.1, 0)), colors, 0.4, 0.9)
          break
      }
    })
    land += delivery === 'projectile' ? t.travel : delivery === 'beam' ? t.beamLand : delivery === 'area' ? t.areaLand : t.selfLand

    this.finishSpell(land, () => {
      const points = delivery === 'self' ? [req.casterPos.clone()] : targets
      for (const p of points) {
        if (recipe.impact === 'heal') vfx.healSparkle(delivery === 'self' ? p : p.clone().setY(p.y - 1.0), colors, 1.1)
        else if (recipe.impact === 'ring') {
          vfx.areaRing(p.clone().setY(delivery === 'self' ? p.y : p.y - 1.0), colors, 0.6, 1.8 * recipe.scale)
          if (delivery !== 'self') vfx.impactBurst(p, colors, 0.45, 0.9 * recipe.scale)
        } else vfx.impactBurst(p, colors, 0.55, 1.3 * recipe.scale)
      }
      req.onImpact()
    })
  }

  /** Impact beat, then the shared recovery. */
  private finishSpell(land: number, onLand: () => void): void {
    const t = this.timings
    this.at(land, onLand)
    this.at(land + t.recover, () => this.anim('spell_exit', 0.15))
    this.at(land + t.recover + t.exit, () => this.anim('idle', 0.2))
    this.end(land + t.recover + t.exit)
  }

  presentShot(req: ShotRequest): void {
    this.begin(req.onDone, req.casterId)
    const t = this.timings
    const colors = req.colors ?? SHOT_COLORS
    const hands = this.handsPosition(req.casterPos, req.facing)
    this.anim('pistol_aim', 0.12)
    this.at(t.shotAim, () => {
      this.anim('pistol_shoot', 0.08)
      this.deps.vfx.impactBurst(hands, colors, 0.18, 0.35)
      this.deps.vfx.projectile(hands, req.target, colors, t.shotTravel, undefined, 0.35)
    })
    this.at(t.shotAim + t.shotTravel, () => {
      this.deps.vfx.impactBurst(req.target, colors, 0.4, 0.8)
      req.onImpact()
    })
    this.at(t.shotAim + t.shotTravel + 0.4, () => this.anim('idle', 0.2))
    this.end(t.shotAim + t.shotTravel + 0.45)
  }

  presentItemUse(req: ItemUseRequest): void {
    this.begin(req.onDone, req.casterId)
    const t = this.timings
    const colors = req.colors ?? ITEM_COLORS
    this.anim('interact', 0.15)
    this.at(t.itemUse, () => {
      this.deps.vfx.healSparkle(req.casterPos.clone(), colors, 0.9)
      req.onUse()
    })
    this.at(t.itemUse + t.itemDone - 0.1, () => this.anim('idle', 0.2))
    this.end(t.itemUse + t.itemDone)
  }

  // ── Clock ────────────────────────────────────────────────────────────────

  update(dt: number): void {
    if (!this.active) return
    this.clock += dt
    this.fireDue(this.clock)
  }

  /** Fire every remaining beat now (rapid-tap skip, battle exit). */
  skip(): void {
    if (!this.active) return
    this.stopSpells()
    this.skipping = true
    try { this.fireDue(Infinity) } finally { this.skipping = false }
  }

  /** Drop the timeline without firing remaining beats (scene teardown). */
  cancel(): void {
    this.stopSpells()
    this.beats = []
    this.onDone = null
    if (this.active && this.casterIsPlayer) this.deps.setPlayerAnimLocked(false)
    this.active = false
    this.currentCaster = null
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private stopSpells(): void {
    for (const h of this.spellHandles) h.stop()
    this.spellHandles = []
  }

  private begin(onDone?: () => void, casterId?: string): void {
    if (this.active) this.skip()
    this.spellHandles = this.spellHandles.filter(h => !h.done)
    this.active = true
    this.clock = 0
    this.beats = []
    this.onDone = onDone ?? null
    this.currentCaster = casterId ?? null
    if (this.casterIsPlayer) this.deps.setPlayerAnimLocked(true)
  }

  private at(time: number, fn: () => void): void {
    this.beats.push({ at: time, fn, fired: false })
  }

  private end(time: number): void {
    this.at(time, () => {
      this.active = false
      if (this.casterIsPlayer) this.deps.setPlayerAnimLocked(false)
      const cb = this.onDone
      this.onDone = null
      cb?.()
    })
  }

  private fireDue(now: number): void {
    // Beats may schedule nothing new, but callbacks (onDone) can start a new timeline —
    // iterate over a snapshot and stop if a new timeline replaced this one.
    const beats = this.beats
    beats.sort((a, b) => a.at - b.at)
    for (const b of beats) {
      if (this.beats !== beats) return
      if (b.fired || b.at > now) continue
      b.fired = true
      try { b.fn() } catch (e) { console.warn('[CastPresenter] beat failed', e) }
    }
  }

  private anim(clip: string, fade: number): void {
    try { this.deps.anim.crossfadeTo(this.casterId, clip, fade) } catch (_) { /* clip missing — keep going */ }
  }

  private handsPosition(feet: THREE.Vector3, facing?: THREE.Vector3): THREE.Vector3 {
    const p = feet.clone()
    p.y += 1.3
    if (facing) p.addScaledVector(facing, 0.45)
    return p
  }

  private centroid(points: THREE.Vector3[], fallback: THREE.Vector3): THREE.Vector3 {
    if (!points.length) return fallback.clone()
    const c = new THREE.Vector3()
    for (const p of points) c.add(p)
    return c.divideScalar(points.length)
  }
}
