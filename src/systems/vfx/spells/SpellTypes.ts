/** Shared vocabulary of the layered spell effects. See docs/ABILITY_SYSTEM.md. */
import type * as THREE from 'three'
import type { VFXColors, VFXHandle } from '../VFXSystem'
import type { SpellKit } from './SpellKit'

export type SpellFamily = 'fire' | 'thunder' | 'wind' | 'frost' | 'tremor' | 'growth'
export type SpellLevel = 1 | 2 | 3

export interface SpellRef { family: SpellFamily; level: SpellLevel }

/** Where one casting of an effect plays (one per target). */
export interface SpellPlacement {
  /** The caster's hands. */
  hands: THREE.Vector3
  /** Ground under the target. */
  ground: THREE.Vector3
  /** Centre of the target's body. */
  chest: THREE.Vector3
}

export interface SpellContext extends SpellPlacement {
  level: SpellLevel
  /** Seconds left until the whole effect ends, measured from this layer's start. */
  remaining: number
  colors: VFXColors
}

export interface SpellLayer {
  /** Lowest level that has this layer; every higher level keeps it. */
  level: SpellLevel
  /** Start, in seconds after the release beat. */
  at: number
  play(kit: SpellKit, ctx: SpellContext): VFXHandle[]
}

/** Per-level numbers, indexed by level − 1. */
export type PerLevel = readonly [number, number, number]

export interface SpellEffectDef {
  family: SpellFamily
  colors: VFXColors
  /** Final hit, in seconds after release: damage lands here, once. */
  hitAt: PerLevel
  /** When the last visual is gone. */
  endAt: PerLevel
  layers: SpellLayer[]
}

/** Pick a per-level value. */
export const byLevel = <T>(level: SpellLevel, values: readonly [T, T, T]): T => values[level - 1]
