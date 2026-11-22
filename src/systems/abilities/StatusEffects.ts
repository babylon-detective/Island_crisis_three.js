/**
 * CombatantStatus — statuses + stat stages for one combatant (party member
 * or enemy). Shared by the battle loop and the field loop (e.g. poison keeps
 * ticking while exploring until cured).
 */
import type { Element, StageStat, StatusId } from './AbilityTypes'
import { NEGATIVE_STATUSES } from './AbilityTypes'

export interface StatusInstance {
  id: StatusId
  /** Remaining turns in battle. Infinity = until cured. */
  turns: number
}

export interface StageInstance {
  value: number
  turns: number
}

export const STATUS_LABELS: Record<StatusId, { icon: string; label: string; adjective: string }> = {
  poison: { icon: '☠️', label: 'Poison', adjective: 'poisoned' },
  sleep: { icon: '💤', label: 'Sleep', adjective: 'asleep' },
  stun: { icon: '💫', label: 'Stun', adjective: 'stunned' },
  bind: { icon: '⛓', label: 'Bind', adjective: 'bound' },
  confuse: { icon: '😵', label: 'Confused', adjective: 'confused' },
  delude: { icon: '🌫', label: 'Deluded', adjective: 'deluded' },
  shielded: { icon: '🧱', label: 'Shielded', adjective: 'shielded' },
  warded: { icon: '🔮', label: 'Warded', adjective: 'warded' },
}

const STAGE_MIN = -3
const STAGE_MAX = 3

export class CombatantStatus {
  private statuses = new Map<StatusId, StatusInstance>()
  private stages = new Map<StageStat, StageInstance>()

  has(id: StatusId): boolean {
    return this.statuses.has(id)
  }

  list(): StatusInstance[] {
    return [...this.statuses.values()]
  }

  /**
   * Apply a status. Negative statuses are absorbed by `warded`.
   * Returns false when blocked.
   */
  apply(id: StatusId, turns: number): boolean {
    if (NEGATIVE_STATUSES.includes(id) && this.statuses.has('warded')) {
      this.statuses.delete('warded')
      return false
    }
    const existing = this.statuses.get(id)
    this.statuses.set(id, { id, turns: Math.max(existing?.turns ?? 0, turns) })
    return true
  }

  remove(id: StatusId): boolean {
    return this.statuses.delete(id)
  }

  /** Remove the given statuses (or all negative). Returns the ones removed. */
  cure(which: StatusId[] | 'all-negative'): StatusId[] {
    const ids = which === 'all-negative' ? NEGATIVE_STATUSES : which
    return ids.filter(id => this.statuses.delete(id))
  }

  getStage(stat: StageStat): number {
    return this.stages.get(stat)?.value ?? 0
  }

  /** Adds stages (clamped −3…+3) and refreshes the duration. Returns the new value. */
  addStage(stat: StageStat, delta: number, turns: number): number {
    const cur = this.stages.get(stat)
    const value = Math.max(STAGE_MIN, Math.min(STAGE_MAX, (cur?.value ?? 0) + delta))
    if (value === 0) this.stages.delete(stat)
    else this.stages.set(stat, { value, turns: Math.max(cur?.turns ?? 0, turns) })
    return value
  }

  /** Multiplier for a stage value: +1 → 1.25, +2 → 1.5, −1 → 0.8, −2 → 0.67 … */
  stageMultiplier(stat: StageStat): number {
    const v = this.getStage(stat)
    return v >= 0 ? 1 + v * 0.25 : 1 / (1 + -v * 0.25)
  }

  /** End-of-round bookkeeping: decrement durations and expire. */
  tickTurn(): StatusId[] {
    const expired: StatusId[] = []
    for (const s of this.statuses.values()) {
      if (!Number.isFinite(s.turns)) continue
      s.turns -= 1
      if (s.turns <= 0) {
        this.statuses.delete(s.id)
        expired.push(s.id)
      }
    }
    for (const [stat, st] of this.stages) {
      st.turns -= 1
      if (st.turns <= 0) this.stages.delete(stat)
    }
    return expired
  }

  /** Battle-only effects (stages, shields, wards, battle-scoped disables) end with the battle. */
  clearBattleScoped(): void {
    this.stages.clear()
    for (const id of ['shielded', 'warded', 'sleep', 'stun', 'bind', 'confuse', 'delude'] as StatusId[]) {
      this.statuses.delete(id)
    }
  }

  clear(): void {
    this.statuses.clear()
    this.stages.clear()
  }

  /** Compact text like "☠️💤 ATK+1 DEF−1". */
  describe(): string {
    const icons = this.list().map(s => STATUS_LABELS[s.id].icon).join('')
    const stages = [...this.stages.entries()]
      .map(([k, v]) => `${k.slice(0, 3).toUpperCase()}${v.value > 0 ? '+' : '−'}${Math.abs(v.value)}`)
      .join(' ')
    return [icons, stages].filter(Boolean).join(' ')
  }
}

// ─── Elemental affinity ──────────────────────────────────────────────────────

/** Opposing pairs: earth ↔ wind, water ↔ fire. */
const WEAKNESS: Record<Element, Element | null> = {
  earth: 'wind', wind: 'earth', water: 'fire', fire: 'water', neutral: null,
}

/**
 * Damage multiplier for an attack element against a defender's element.
 * Same element → resisted, opposing element → weak.
 */
export function elementMultiplier(attack: Element, defender: Element): number {
  if (attack === 'neutral' || defender === 'neutral') return 1
  if (attack === defender) return 0.5
  if (WEAKNESS[defender] === attack) return 1.5
  return 1
}

/** Deterministic element for an enemy id (until enemy definitions carry one). */
export function elementForId(id: string): Element {
  const elements: Element[] = ['earth', 'water', 'fire', 'wind']
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return elements[Math.abs(h) % elements.length]
}

export const ELEMENT_ICONS: Record<Element, string> = {
  earth: '🟫', water: '🟦', fire: '🟥', wind: '🟪', neutral: '⬜',
}
