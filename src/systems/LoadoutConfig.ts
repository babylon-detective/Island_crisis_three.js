/**
 * LoadoutConfig — which items / abilities appear in each menu, and in what order.
 *
 * Two independent loadouts, edited from the Deep Menu (I / gamepad Y) LOADOUT card:
 *   field  → Quick Menu ring (J / gamepad X) while exploring
 *   battle → ITM / ABL rings opened from the battle action bar
 *
 * Each (context, tier) stores an explicit order plus a set of switched-off ids.
 * Everything is resolved against what is currently *available* (owned items,
 * learned abilities): ids that are no longer available are skipped, and newly
 * available ones are appended (enabled while there is room). At most
 * MAX_LOADOUT_SLOTS entries are enabled per tier.
 */

export type LoadoutContext = 'field' | 'battle'
export type LoadoutTier = 'items' | 'abilities'

export const MAX_LOADOUT_SLOTS = 8

export interface LoadoutEntry {
  id: string
  enabled: boolean
}

interface TierState { order: string[]; off: string[] }
type StoreShape = Record<LoadoutContext, Record<LoadoutTier, TierState>>

const STORAGE_KEY = 'island-crisis.loadout_v1'

function emptyStore(): StoreShape {
  return {
    field: { items: { order: [], off: [] }, abilities: { order: [], off: [] } },
    battle: { items: { order: [], off: [] }, abilities: { order: [], off: [] } },
  }
}

function readStore(): StoreShape {
  const base = emptyStore()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<StoreShape>
    for (const ctx of ['field', 'battle'] as const) {
      for (const tier of ['items', 'abilities'] as const) {
        const t = parsed?.[ctx]?.[tier]
        if (t && Array.isArray(t.order) && Array.isArray(t.off)) {
          base[ctx][tier] = {
            order: t.order.filter((x): x is string => typeof x === 'string'),
            off: t.off.filter((x): x is string => typeof x === 'string'),
          }
        }
      }
    }
  } catch {
    // corrupt / unavailable storage — fall back to defaults
  }
  return base
}

function writeStore(store: StoreShape): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // storage unavailable — non-fatal
  }
}

/**
 * Full ordered list for the editor: every available id with its enabled flag.
 * The slot cap is applied here, so entries past the 8th enabled one show as off.
 */
export function getLoadoutEntries(ctx: LoadoutContext, tier: LoadoutTier, available: string[]): LoadoutEntry[] {
  const state = readStore()[ctx][tier]
  const avail = new Set(available)
  const off = new Set(state.off)
  const ordered = state.order.filter(id => avail.has(id))
  for (const id of available) if (!ordered.includes(id)) ordered.push(id)
  let enabledCount = 0
  return ordered.map(id => {
    const enabled = !off.has(id) && enabledCount < MAX_LOADOUT_SLOTS
    if (enabled) enabledCount++
    return { id, enabled }
  })
}

/** Ids that should appear in the menu, in display order (≤ MAX_LOADOUT_SLOTS). */
export function getLoadout(ctx: LoadoutContext, tier: LoadoutTier, available: string[]): string[] {
  return getLoadoutEntries(ctx, tier, available).filter(e => e.enabled).map(e => e.id)
}

/** Persist the materialised entry list (keeps ids that are temporarily unavailable). */
function saveEntries(ctx: LoadoutContext, tier: LoadoutTier, entries: LoadoutEntry[]): void {
  const store = readStore()
  const prev = store[ctx][tier]
  const listed = new Set(entries.map(e => e.id))
  // Keep remembered-but-unavailable ids (e.g. a used-up potion) at the end so they return in place later.
  const order = [...entries.map(e => e.id), ...prev.order.filter(id => !listed.has(id))]
  const off = [...entries.filter(e => !e.enabled).map(e => e.id), ...prev.off.filter(id => !listed.has(id))]
  store[ctx][tier] = { order, off }
  writeStore(store)
}

/**
 * Switch an entry on/off. Returns false when switching on would exceed the
 * slot cap (the caller plays a "dud" sound).
 */
export function toggleLoadoutEntry(ctx: LoadoutContext, tier: LoadoutTier, id: string, available: string[]): boolean {
  const entries = getLoadoutEntries(ctx, tier, available)
  const entry = entries.find(e => e.id === id)
  if (!entry) return false
  if (!entry.enabled && entries.filter(e => e.enabled).length >= MAX_LOADOUT_SLOTS) return false
  entry.enabled = !entry.enabled
  saveEntries(ctx, tier, entries)
  return true
}

/** Swap an entry with its neighbour (dir -1 = earlier, +1 = later). */
export function moveLoadoutEntry(ctx: LoadoutContext, tier: LoadoutTier, id: string, dir: -1 | 1, available: string[]): boolean {
  const entries = getLoadoutEntries(ctx, tier, available)
  const idx = entries.findIndex(e => e.id === id)
  const swap = idx + dir
  if (idx === -1 || swap < 0 || swap >= entries.length) return false
  ;[entries[idx], entries[swap]] = [entries[swap], entries[idx]]
  saveEntries(ctx, tier, entries)
  return true
}

export function resetLoadout(ctx: LoadoutContext, tier: LoadoutTier): void {
  const store = readStore()
  store[ctx][tier] = { order: [], off: [] }
  writeStore(store)
}
