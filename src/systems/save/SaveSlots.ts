/**
 * SaveSlots — raw slot storage (5 slots in localStorage).
 *
 * Deliberately free of Three.js / game imports so the title screen can list
 * slots (CONTINUE) before main.ts is loaded. SaveSystem writes the `data`
 * part; everything here only reads/writes whole records and their `meta`.
 */

export const SAVE_SLOT_COUNT = 5
export const SAVE_VERSION = 1
const KEY_PREFIX = 'island-crisis.save.slot'
const LAST_KEY = 'island-crisis.save.last'

export interface SaveMeta {
  /** epoch ms */
  savedAt: number
  playtimeSec: number
  level: number
  /** Keeper anchor label ("Landing Beach") — where the journey was recorded. */
  location: string
  keeperId: string
  moonPhase: string
  /** CSS colours of the party members, leader first. */
  members: string[]
  gold: number
}

export interface SaveRecord {
  version: number
  meta: SaveMeta
  data: Record<string, unknown>
}

const keyOf = (slot: number) => `${KEY_PREFIX}${slot}`

export function isValidSlot(slot: number): boolean {
  return Number.isInteger(slot) && slot >= 1 && slot <= SAVE_SLOT_COUNT
}

export function readSlot(slot: number): SaveRecord | null {
  if (!isValidSlot(slot)) return null
  try {
    const raw = localStorage.getItem(keyOf(slot))
    if (!raw) return null
    const rec = JSON.parse(raw) as SaveRecord
    if (!rec || typeof rec !== 'object' || !rec.meta || !rec.data) return null
    return rec
  } catch {
    return null
  }
}

export function writeSlot(slot: number, rec: SaveRecord): boolean {
  if (!isValidSlot(slot)) return false
  try {
    localStorage.setItem(keyOf(slot), JSON.stringify(rec))
    localStorage.setItem(LAST_KEY, String(slot))
    return true
  } catch (err) {
    console.warn('💾 Save failed (storage full or unavailable)', err)
    return false
  }
}

export function deleteSlot(slot: number): void {
  try { localStorage.removeItem(keyOf(slot)) } catch { /* non-fatal */ }
}

/** Meta for slots 1..5 (null = empty). Index 0 is slot 1. */
export function listSlotMeta(): Array<SaveMeta | null> {
  const out: Array<SaveMeta | null> = []
  for (let s = 1; s <= SAVE_SLOT_COUNT; s++) out.push(readSlot(s)?.meta ?? null)
  return out
}

export function anySaves(): boolean {
  return listSlotMeta().some(m => m !== null)
}

/** The slot written most recently (default highlight in the pickers). */
export function lastUsedSlot(): number {
  try {
    const n = Number(localStorage.getItem(LAST_KEY))
    if (isValidSlot(n) && readSlot(n)) return n
  } catch { /* ignore */ }
  const metas = listSlotMeta()
  let best = 0
  let bestAt = -1
  metas.forEach((m, i) => { if (m && m.savedAt > bestAt) { bestAt = m.savedAt; best = i + 1 } })
  return best || 1
}

export function formatPlaytime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`
}

export function formatSavedAt(ms: number): string {
  try {
    const d = new Date(ms)
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}
