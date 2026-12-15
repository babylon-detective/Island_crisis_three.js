/**
 * CombatStats — the numbers behind party-vs-party battles.
 *
 *   SPD  decides which side acts first (initiative), the order party members
 *        are prompted for commands, and the order every action executes.
 *   ATK / DEF  basic attack damage:  max(1, ATK + d5 − ⌊DEF/2⌋)
 *   Hit chance  90 % ± 2 % per point of SPD difference, clamped 60–98 %.
 *
 * Enemy stats are per NPC class; party stats live in PartyRoster.
 * Tunable live from the debug GUI (Battle → Party & turns).
 */
import type { NPCClass } from '../NPCSystem'

export interface CombatStats {
  maxHP: number
  atk: number
  def: number
  spd: number
}

export const ENEMY_STATS: Record<NPCClass, CombatStats> = {
  red:    { maxHP: 18, atk: 5, def: 2, spd: 5 },
  green:  { maxHP: 16, atk: 4, def: 2, spd: 7 },
  blue:   { maxHP: 22, atk: 4, def: 4, spd: 4 },
  // Recruitable classes never fight the player; listed for completeness.
  orange: { maxHP: 40, atk: 8, def: 4, spd: 3 },
  purple: { maxHP: 26, atk: 3, def: 2, spd: 6 },
  yellow: { maxHP: 28, atk: 5, def: 2, spd: 10 },
  white:  { maxHP: 99, atk: 0, def: 9, spd: 1 }, // the Keeper — talk only
}

export const TURN_TUNING = {
  /** Base hit chance for basic attacks. */
  baseHit: 0.9,
  /** Hit chance change per point of (attacker SPD − defender SPD). */
  hitPerSpd: 0.02,
  minHit: 0.6,
  maxHit: 0.98,
  /** Initiative = average side SPD + d6 + bias. */
  initiativeDie: 6,
  /** Bonus for the side that started the fight (enemy ambush / player challenge). */
  initiativeBias: 3,
  /** Escape chance = 50 % + 5 % per point of (party avg SPD − enemy avg SPD), 50–100 %. */
  escapeBase: 0.5,
  escapePerSpd: 0.05,
  /** A missed basic attack skips that side's next N actions this round. */
  missTurnPenalty: 2,
}

export function rollBasicDamage(atk: number, def: number, bonus = 0): number {
  return Math.max(1, atk + bonus + Math.floor(Math.random() * 5) - Math.floor(def / 2))
}

export function hitChance(attackerSpd: number, defenderSpd: number): number {
  const t = TURN_TUNING
  return Math.max(t.minHit, Math.min(t.maxHit, t.baseHit + (attackerSpd - defenderSpd) * t.hitPerSpd))
}

export function rollInitiative(avgSpd: number, bias: number): number {
  return avgSpd + 1 + Math.floor(Math.random() * TURN_TUNING.initiativeDie) + bias
}

export function average(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0
}
