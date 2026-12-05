/**
 * SaveSystem — classic save points. Progress is kept only when the journey is
 * recorded at the Keeper (or via the console). See docs/SAVE_SYSTEM.md.
 *
 * Every system that owns progress registers a participant:
 *   capture() → JSON-safe snapshot
 *   restore() → apply a snapshot (CONTINUE / "Remember the journey")
 *   reset()   → fresh journey (START)
 *
 * Participants are applied in registration order, so register dependencies
 * first (e.g. items before abilities, party before the player body).
 */
import {
  type SaveMeta, type SaveRecord, SAVE_VERSION,
  readSlot, writeSlot, isValidSlot, listSlotMeta,
} from './SaveSlots'

export interface SaveParticipant {
  key: string
  capture(): unknown
  restore(data: unknown): void
  reset(): void
}

export type SaveEvent =
  | { type: 'saved'; slot: number }
  | { type: 'loaded'; slot: number }
  | { type: 'new-game' }

export class SaveSystem {
  private participants: SaveParticipant[] = []
  private metaProvider: (() => Omit<SaveMeta, 'savedAt'>) | null = null
  private listeners: Array<(e: SaveEvent) => void> = []
  /** Slot the current journey was loaded from / last recorded to (0 = none). */
  private currentSlot = 0

  register(p: SaveParticipant): void {
    this.participants = this.participants.filter(x => x.key !== p.key)
    this.participants.push(p)
  }

  setMetaProvider(fn: () => Omit<SaveMeta, 'savedAt'>): void {
    this.metaProvider = fn
  }

  onEvent(cb: (e: SaveEvent) => void): void {
    this.listeners.push(cb)
  }

  getCurrentSlot(): number { return this.currentSlot }

  listSlots(): Array<SaveMeta | null> { return listSlotMeta() }

  /** Record the journey into `slot` (1..5). */
  save(slot: number): boolean {
    if (!isValidSlot(slot)) return false
    const data: Record<string, unknown> = {}
    for (const p of this.participants) {
      try { data[p.key] = p.capture() } catch (err) { console.error(`💾 capture "${p.key}" failed`, err) }
    }
    const meta: SaveMeta = {
      savedAt: Date.now(),
      playtimeSec: 0, level: 1, location: '', keeperId: '', moonPhase: 'new', members: [], gold: 0,
      ...(this.metaProvider?.() ?? {}),
    }
    const rec: SaveRecord = { version: SAVE_VERSION, meta, data }
    if (!writeSlot(slot, rec)) return false
    this.currentSlot = slot
    this.emit({ type: 'saved', slot })
    console.log(`💾 Journey recorded in slot ${slot}`)
    return true
  }

  /** Restore slot `slot`. Missing participant data falls back to reset(). */
  load(slot: number): boolean {
    const rec = readSlot(slot)
    if (!rec) return false
    for (const p of this.participants) {
      try {
        if (p.key in rec.data) p.restore(rec.data[p.key])
        else p.reset()
      } catch (err) {
        console.error(`💾 restore "${p.key}" failed — resetting it`, err)
        try { p.reset() } catch { /* ignore */ }
      }
    }
    this.currentSlot = slot
    this.emit({ type: 'loaded', slot })
    console.log(`💾 Journey restored from slot ${slot}`)
    return true
  }

  /** START — a fresh journey. Slots are left untouched. */
  newGame(): void {
    for (const p of this.participants) {
      try { p.reset() } catch (err) { console.error(`💾 reset "${p.key}" failed`, err) }
    }
    this.currentSlot = 0
    this.emit({ type: 'new-game' })
  }

  private emit(e: SaveEvent): void {
    for (const l of this.listeners) {
      try { l(e) } catch (err) { console.error('💾 SaveSystem listener failed', err) }
    }
  }
}
