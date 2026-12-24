/**
 * SpellEffects — plays the layered spell effects on the VFX clock.
 *
 * A family is one list of timed layers; level N plays every layer whose `level`
 * is ≤ N, so each level is the previous one plus its own additions. Damage is
 * not resolved here: AbilityCastPresenter schedules it at `hitAt`.
 */
import * as THREE from 'three'
import type { VFXHandle, VFXSystem } from '../VFXSystem'
import { SpellKit } from './SpellKit'
import type { SpellContext, SpellEffectDef, SpellFamily, SpellLevel, SpellPlacement, SpellRef } from './SpellTypes'
import { byLevel } from './SpellTypes'
import { fire } from './fire'
import { thunder } from './thunder'
import { wind } from './wind'
import { frost } from './frost'
import { tremor } from './tremor'
import { growth } from './growth'

export const SPELL_EFFECTS: Record<SpellFamily, SpellEffectDef> = { fire, thunder, wind, frost, tremor, growth }
export const SPELL_FAMILIES = Object.keys(SPELL_EFFECTS) as SpellFamily[]
export const SPELL_LEVELS: readonly SpellLevel[] = [1, 2, 3]

export const spellHitAt = (ref: SpellRef): number => byLevel(ref.level, SPELL_EFFECTS[ref.family].hitAt)

interface RunningSpell {
  def: SpellEffectDef
  level: SpellLevel
  placements: SpellPlacement[]
  elapsed: number
  end: number
  /** Index into `pending` layers (sorted by start). */
  next: number
  pending: SpellEffectDef['layers']
  live: VFXHandle[]
  done: boolean
}

export class SpellEffects {
  private readonly kit: SpellKit
  private running: RunningSpell[] = []

  constructor(vfx: VFXSystem) {
    this.kit = new SpellKit(vfx)
  }

  /** Start an effect at every placement. stop() removes it at once. */
  play(ref: SpellRef, placements: SpellPlacement[]): VFXHandle {
    const def = SPELL_EFFECTS[ref.family]
    const spell: RunningSpell = {
      def, level: ref.level, placements, elapsed: 0, end: byLevel(ref.level, def.endAt), next: 0,
      pending: def.layers.filter(l => l.level <= ref.level).sort((a, b) => a.at - b.at),
      live: [], done: false,
    }
    this.running.push(spell)
    this.startDue(spell)
    return {
      stop: () => this.stop(spell),
      get done() { return spell.done },
    }
  }

  update(dt: number): void {
    for (const s of this.running) {
      if (s.done) continue
      s.elapsed += dt
      this.startDue(s)
      if (s.elapsed >= s.end && s.next >= s.pending.length) s.done = true
    }
    if (this.running.some(s => s.done)) this.running = this.running.filter(s => !s.done)
  }

  clear(): void {
    for (const s of this.running) this.stop(s)
    this.running = []
  }

  dispose(): void {
    this.clear()
    this.kit.dispose()
  }

  /**
   * Compile every spell shader before the first cast: play each level-3 layer once,
   * far below the world, for a few frames. Finished materials keep their programs.
   */
  warmUp(): VFXHandle[] {
    const ground = new THREE.Vector3(0, -500, 0)
    const chest = ground.clone().setY(-499)
    const hands = chest.clone().setX(3)
    return SPELL_FAMILIES.flatMap(family => {
      const { colors, layers } = SPELL_EFFECTS[family]
      return layers.flatMap(l => l.play(this.kit, { hands, ground, chest, level: 3, remaining: 1, colors }))
    })
  }

  private startDue(s: RunningSpell): void {
    while (s.next < s.pending.length && s.pending[s.next].at <= s.elapsed) {
      const layer = s.pending[s.next++]
      for (const p of s.placements) {
        const ctx: SpellContext = { ...p, level: s.level, remaining: s.end - layer.at, colors: s.def.colors }
        s.live.push(...layer.play(this.kit, ctx))
      }
    }
  }

  private stop(s: RunningSpell): void {
    s.done = true
    for (const h of s.live) h.stop()
    s.live = []
  }
}
