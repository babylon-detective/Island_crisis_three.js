/**
 * PartyRoster — who travels and fights with the player.
 *
 * The Player is always member 0. Up to three recruitable allies (Ember,
 * Vesper, Sol) join through dialogue quests (see main.ts registerRecruitDialogues)
 * and then follow the player as a cluster (NPCAISystem 'party-follow') and
 * fight in battle (BattleSystem party-vs-party turns).
 *
 * Ally HP / EP / KO live here and persist in localStorage; the Player's HP
 * stays in PlayerStatsSystem and EP in AbilitySystem.
 */
import type { NPCClass } from '../NPCSystem'
import type { CombatStats } from './CombatStats'

export type AllyId = 'ember' | 'vesper' | 'sol'
export type MemberId = 'player' | AllyId

export interface AllyDefinition {
  id: AllyId
  name: string
  /** NPC id of the character in the world. */
  npcId: string
  npcClass: NPCClass
  /** CSS colour for the party panel / chips. */
  color: string
  stats: CombatStats & { maxEP: number }
  /** Battle abilities (catalog ids) shown on this ally's ABL ring. */
  abilities: string[]
  /** Melee allies dash in on ATK; ranged allies shoot in place. */
  weaponStyle: 'melee' | 'ranged'
  /** Short role line for menus. */
  role: string
}

export const PLAYER_COMBAT: { atk: number; def: number; spd: number } = { atk: 5, def: 2, spd: 6 }
export const PLAYER_COLOR = '#ff6b6b'

export const ALLY_DEFS: Record<AllyId, AllyDefinition> = {
  ember: {
    id: 'ember', name: 'Ember', npcId: 'recruit-ember', npcClass: 'orange', color: '#ff9a3c',
    stats: { maxHP: 40, maxEP: 16, atk: 8, def: 4, spd: 3 },
    abilities: ['thorn-strike', 'spire', 'guard'],
    weaponStyle: 'melee',
    role: 'Bruiser · heavy hits, slow',
  },
  vesper: {
    id: 'vesper', name: 'Vesper', npcId: 'recruit-vesper', npcClass: 'purple', color: '#b78cff',
    stats: { maxHP: 26, maxEP: 40, atk: 3, def: 2, spd: 6 },
    abilities: ['cure', 'wish', 'revive', 'sleep'],
    weaponStyle: 'melee',
    role: 'Healer · restores the party',
  },
  sol: {
    id: 'sol', name: 'Sol', npcId: 'recruit-sol', npcClass: 'yellow', color: '#ffd84a',
    stats: { maxHP: 28, maxEP: 24, atk: 5, def: 2, spd: 10 },
    abilities: ['whirlwind', 'frost', 'halt'],
    weaponStyle: 'ranged',
    role: 'Scout · fastest, fires from range',
  },
}

export const ALLY_IDS: AllyId[] = ['ember', 'vesper', 'sol']

interface AllyState { hp: number; ep: number; following: boolean; hpFrac?: number }

interface RosterSave {
  recruited: AllyId[]
  state: Partial<Record<AllyId, AllyState>>
}

const STORAGE_KEY = 'island-crisis.party_v1'

export class PartyRoster {
  private recruited: AllyId[] = []
  private state = new Map<AllyId, AllyState>()
  private listeners: Array<() => void> = []

  constructor() {
    this.load()
  }

  // ── Queries ─────────────────────────────────────────────────────────────

  isRecruited(id: AllyId): boolean { return this.recruited.includes(id) }

  /** Recruited allies in join order. */
  getAllies(): AllyDefinition[] { return this.recruited.map(id => ALLY_DEFS[id]) }

  /** Recruited allies currently travelling with the player (fight in battles). */
  getActiveAllies(): AllyDefinition[] {
    return this.getAllies().filter(a => this.state.get(a.id)?.following !== false)
  }

  /** Member ids in party order (Player first). */
  getMemberIds(activeOnly = true): MemberId[] {
    return ['player', ...(activeOnly ? this.getActiveAllies() : this.getAllies()).map(a => a.id)]
  }

  allyByNpcId(npcId: string): AllyDefinition | null {
    return ALLY_IDS.map(id => ALLY_DEFS[id]).find(a => a.npcId === npcId) ?? null
  }

  isFollowing(id: AllyId): boolean { return this.isRecruited(id) && this.state.get(id)?.following !== false }

  getHP(id: AllyId): number { return this.state.get(id)?.hp ?? ALLY_DEFS[id].stats.maxHP }
  getEP(id: AllyId): number { return this.state.get(id)?.ep ?? ALLY_DEFS[id].stats.maxEP }

  // ── Mutations ───────────────────────────────────────────────────────────

  recruit(id: AllyId): boolean {
    if (this.isRecruited(id)) return false
    this.recruited.push(id)
    const s = ALLY_DEFS[id].stats
    this.state.set(id, { hp: s.maxHP, ep: s.maxEP, following: true })
    this.save()
    this.emit()
    return true
  }

  dismissAll(): void {
    this.recruited = []
    this.state.clear()
    this.save()
    this.emit()
  }

  setFollowing(id: AllyId, following: boolean): void {
    const st = this.ensure(id)
    if (st.following === following) return
    st.following = following
    this.save()
    this.emit()
  }

  setHP(id: AllyId, hp: number): void {
    const st = this.ensure(id)
    st.hp = Math.max(0, Math.min(ALLY_DEFS[id].stats.maxHP, Math.round(hp)))
    this.save()
  }

  setEP(id: AllyId, ep: number): void {
    const st = this.ensure(id)
    st.ep = Math.max(0, Math.min(ALLY_DEFS[id].stats.maxEP, Math.round(ep)))
    this.save()
  }

  /** After a battle, fallen allies get back up with 1 HP. */
  reviveFallen(): void {
    for (const id of this.recruited) {
      const st = this.ensure(id)
      if (st.hp <= 0) st.hp = 1
    }
    this.save()
  }

  /** Field rest: everyone back to full (console / inn hook). */
  restoreAll(): void {
    for (const id of this.recruited) {
      const st = this.ensure(id)
      st.hp = ALLY_DEFS[id].stats.maxHP
      st.ep = ALLY_DEFS[id].stats.maxEP
    }
    this.save()
  }

  /**
   * Per footstep while exploring: allies regain EP, and a little HP (field
   * potions only heal the Player). Fallen allies stay down until revived.
   */
  regen(epAmount: number, hpAmount = epAmount * 0.4): void {
    let changed = false
    for (const id of this.recruited) {
      const st = this.ensure(id)
      if (st.hp <= 0) continue
      const s = ALLY_DEFS[id].stats
      if (st.ep < s.maxEP) { st.ep = Math.min(s.maxEP, st.ep + epAmount); changed = true }
      if (st.hp < s.maxHP) { st.hpFrac = (st.hpFrac ?? 0) + hpAmount; const whole = Math.floor(st.hpFrac); if (whole) { st.hp = Math.min(s.maxHP, st.hp + whole); st.hpFrac -= whole; changed = true } }
    }
    if (changed) this.saveThrottled()
  }

  onChange(cb: () => void): () => void {
    this.listeners.push(cb)
    return () => { this.listeners = this.listeners.filter(l => l !== cb) }
  }

  describe(): string {
    if (!this.recruited.length) return 'Party: Player only.'
    return 'Party: Player, ' + this.recruited.map(id => {
      const d = ALLY_DEFS[id]
      return `${d.name} ${this.getHP(id)}/${d.stats.maxHP} HP ${Math.floor(this.getEP(id))}/${d.stats.maxEP} EP${this.isFollowing(id) ? '' : ' (waiting)'}`
    }).join(', ')
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private ensure(id: AllyId): AllyState {
    let st = this.state.get(id)
    if (!st) {
      st = { hp: ALLY_DEFS[id].stats.maxHP, ep: ALLY_DEFS[id].stats.maxEP, following: true }
      this.state.set(id, st)
    }
    return st
  }

  private emit(): void {
    for (const l of this.listeners) {
      try { l() } catch (err) { console.error('🧑‍🤝‍🧑 PartyRoster listener failed', err) }
    }
  }

  private lastSave = 0
  private saveThrottled(): void {
    if (performance.now() - this.lastSave > 3000) this.save()
  }

  private save(): void {
    this.lastSave = performance.now()
    const data: RosterSave = { recruited: this.recruited, state: Object.fromEntries(this.state) }
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)) } catch { /* non-fatal */ }
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const data = JSON.parse(raw) as Partial<RosterSave>
      this.recruited = (data.recruited ?? []).filter((id): id is AllyId => ALLY_IDS.includes(id as AllyId))
      this.recruited = [...new Set(this.recruited)]
      for (const id of this.recruited) {
        const s = data.state?.[id]
        const def = ALLY_DEFS[id].stats
        this.state.set(id, {
          hp: typeof s?.hp === 'number' ? Math.max(0, Math.min(def.maxHP, s.hp)) : def.maxHP,
          ep: typeof s?.ep === 'number' ? Math.max(0, Math.min(def.maxEP, s.ep)) : def.maxEP,
          following: s?.following !== false,
        })
      }
    } catch {
      this.recruited = []
      this.state.clear()
    }
  }
}
