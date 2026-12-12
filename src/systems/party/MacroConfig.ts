/**
 * MacroConfig — saved "favourite combinations": one round of commands for
 * the whole party. In battle, J / gamepad X / the AUT icon opens the Auto menu
 * (Replay · Auto-Act · Set-Actions · Macros); the chosen mode repeats every
 * round until L / B / right click cancels it (docs/PARTY_AND_TURNS.md).
 *
 * Macros are edited in the Deep Menu MACRO card. The Replay plan (the party's
 * last hand-picked round) is kept here too. Both persist in localStorage.
 */
import type { MemberId } from './PartyRoster'

export type MacroActionKind = 'attack' | 'ability' | 'item' | 'guard'

export type MacroTargetRule =
  | 'focus'            // the enemy currently highlighted
  | 'lowest-hp-enemy'
  | 'highest-hp-enemy'
  | 'weakest-ally'     // lowest HP % party member (heals / items)
  | 'self'

export interface MacroEntry {
  kind: MacroActionKind
  /** Ability id (kind 'ability') or item id (kind 'item'). */
  ref?: string
  target: MacroTargetRule
}

export interface Macro {
  name: string
  entries: Partial<Record<MemberId, MacroEntry>>
}

export const MAX_MACROS = 4
export const MACRO_NAMES = ['Rush', 'Focus Fire', 'Sustain', 'Guard Up', 'Burst', 'Patient', 'Combo', 'Cleanup']
export const TARGET_RULES: MacroTargetRule[] = ['focus', 'lowest-hp-enemy', 'highest-hp-enemy', 'weakest-ally', 'self']
export const TARGET_RULE_LABEL: Record<MacroTargetRule, string> = {
  'focus': '◎ Focus',
  'lowest-hp-enemy': '↓ Weakest foe',
  'highest-hp-enemy': '↑ Toughest foe',
  'weakest-ally': '♥ Weakest ally',
  'self': '● Self',
}

const STORAGE_KEY = 'island-crisis.macros_v1'

function defaultMacros(): Macro[] {
  return [
    { name: 'Rush', entries: {} },               // empty entry → ATK on focus
    { name: 'Focus Fire', entries: {} },
    { name: 'Sustain', entries: {} },
    { name: 'Guard Up', entries: { player: { kind: 'guard', target: 'self' } } },
  ]
}

/** What a member does when its macro entry is missing. */
export const DEFAULT_ENTRY: MacroEntry = { kind: 'attack', target: 'focus' }

let cache: Macro[] | null = null
let lastUsed = 0

export function getMacros(): Macro[] {
  if (cache) return cache
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) as { macros?: Macro[]; lastUsed?: number } : null
    const list = Array.isArray(parsed?.macros) ? parsed!.macros!.slice(0, MAX_MACROS) : []
    while (list.length < MAX_MACROS) list.push(defaultMacros()[list.length])
    cache = list.map(m => ({ name: typeof m?.name === 'string' ? m.name : 'Macro', entries: m?.entries ?? {} }))
    lastUsed = Math.max(0, Math.min(MAX_MACROS - 1, parsed?.lastUsed ?? 0))
  } catch {
    cache = defaultMacros()
  }
  return cache
}

export function getMacro(index: number): Macro {
  return getMacros()[Math.max(0, Math.min(MAX_MACROS - 1, index))]
}

export function setMacroEntry(index: number, member: MemberId, entry: MacroEntry | null): void {
  const m = getMacro(index)
  if (entry) m.entries[member] = entry
  else delete m.entries[member]
  save()
}

export function setMacroName(index: number, name: string): void {
  getMacro(index).name = name
  save()
}

export function getLastUsedMacro(): number {
  getMacros()
  return lastUsed
}

export function setLastUsedMacro(index: number): void {
  lastUsed = Math.max(0, Math.min(MAX_MACROS - 1, index))
  save()
}

export function resetMacros(): void {
  cache = defaultMacros()
  lastUsed = 0
  save()
}

function save(): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ macros: getMacros(), lastUsed })) } catch { /* non-fatal */ }
}


// ── Plans: Replay (last hand-picked round) and Set-Actions ─────────────────

/** A macro entry that can also name the exact party member it targets (heals "as before"). */
export interface PlanEntry extends MacroEntry {
  targetMember?: MemberId
}

/** One round of commands for the whole party. */
export type PartyPlan = Partial<Record<MemberId, PlanEntry>>

const REPLAY_KEY = 'island-crisis.replay_v1'
let replayCache: PartyPlan | null | undefined

/** The last round the party chose by hand (carries across battles), or null. */
export function getReplayPlan(): PartyPlan | null {
  if (replayCache !== undefined) return replayCache
  try {
    const raw = localStorage.getItem(REPLAY_KEY)
    const parsed = raw ? JSON.parse(raw) as PartyPlan : null
    replayCache = parsed && typeof parsed === 'object' && Object.keys(parsed).length ? parsed : null
  } catch {
    replayCache = null
  }
  return replayCache
}

export function setReplayPlan(plan: PartyPlan): void {
  replayCache = plan
  try { localStorage.setItem(REPLAY_KEY, JSON.stringify(plan)) } catch { /* non-fatal */ }
}
