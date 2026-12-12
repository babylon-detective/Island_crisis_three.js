/**
 * LeaderSwap — field party leader with a body swap (docs/PARTY_AND_TURNS.md).
 *
 * The controlled body (PlayerController) never changes; what it *shows*
 * does. With leader L:
 *   - the player body wears L's look (L = 'player' → its own look)
 *   - L's NPC body (when L is an ally) wears the Player's look and walks in
 *     L's trail slot, so it reads as "the Player stepped back into the line"
 *   - every other ally body wears its own look
 * The AbilitySystem field caster becomes L: the Quick Menu ABL ring shows L's
 * field kit and L's EP; Player-only casts exclude ally-exclusive verbs.
 *
 * Battles show everyone as themselves (the round engine is member-based), so
 * the swap is suspended on battle start and re-applied afterwards.
 *
 * Controls: O / U (keyboard), RB / LB (gamepad), the leader chip (touch).
 */
import * as THREE from 'three'
import { applyBodyLook, type NPCSystem } from '../NPCSystem'
import type { AbilitySystem } from '../abilities/AbilitySystem'
import type { FieldInteractableSystem } from '../abilities/FieldInteractables'
import {
  type PartyRoster, type MemberId, type AllyId, ALLY_DEFS, ALLY_IDS, EXCLUSIVE_FIELD_VERBS,
  memberName, memberColor,
} from './PartyRoster'

export interface LeaderSwapDeps {
  roster: PartyRoster
  npcSystem: NPCSystem
  abilities: AbilitySystem
  field: FieldInteractableSystem | null
  getPlayerBody(): THREE.Object3D | null
  getPlayerPosition(): THREE.Vector3
  /** Register following allies with the AbilitySystem (BattleSystem.syncPartyMembers). */
  syncPartyMembers(): void
  /** Field-only gate: no battle, dialogue, menus, pause, swim, climb or cast. */
  canSwap(): boolean
  toast(msg: string, tone?: 'ok' | 'fail' | 'info'): void
  puff?(pos: THREE.Vector3, color: string): void
  playSfx?(id: 'click' | 'confirm' | 'dud'): void
  /** A dialogue tree may depend on who leads (the ally's own body shows the Player). */
  onLeaderChanged?(leader: MemberId, previous: MemberId): void
}

export class LeaderSwap {
  private suspended = false
  private chip: HTMLButtonElement | null = null
  private hintTimer = 0
  private hinted = new Map<string, number>()

  constructor(private deps: LeaderSwapDeps) {
    const owners = new Map<string, string>()
    for (const [verb, ally] of EXCLUSIVE_FIELD_VERBS) owners.set(verb, ALLY_DEFS[ally].name)
    deps.abilities.setFieldExclusives(owners)
    deps.roster.onLeaderChange((leader, prev) => this.onLeaderChange(leader, prev))
    deps.roster.onChange(() => { this.deps.roster.validateLeader(); this.refresh() })
    this.buildChip()
    this.refresh()
  }

  /** O / RB (next) · U / LB (previous) · chip tap. */
  cycle(dir: 1 | -1, source: 'keyboard' | 'gamepad' | 'touch'): boolean {
    const roster = this.deps.roster
    if (roster.getLeaderCandidates().length < 2) {
      if (source !== 'gamepad') this.deps.toast('No one else to lead — recruit allies first.', 'info')
      this.deps.playSfx?.('dud')
      return false
    }
    if (!this.deps.canSwap()) { this.deps.playSfx?.('dud'); return false }
    return roster.cycleLeader(dir) !== null
  }

  /** `fromMenu`: the PARTY card (the Deep Menu is open, so the field gate is skipped; battle still blocks it). */
  setLeader(id: MemberId, fromMenu = false): boolean {
    if (this.suspended) return false
    if (!fromMenu && !this.deps.canSwap()) return false
    return this.deps.roster.setLeader(id)
  }

  /** Battle start → everyone shows as themselves; battle end → swap restored. */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return
    this.suspended = suspended
    if (!suspended) this.deps.roster.validateLeader()
    this.applyLooks()
    this.updateChip()
  }

  /** Re-apply looks + caster (after load / recruit / dismiss). */
  refresh(): void {
    this.deps.syncPartyMembers()
    const leader = this.deps.roster.getLeader()
    this.deps.abilities.setFieldLeader(
      leader === 'player' ? null : leader,
      leader === 'player' ? null : ALLY_DEFS[leader].fieldAbilities,
    )
    this.applyLooks()
    this.updateChip()
  }

  private onLeaderChange(leader: MemberId, prev: MemberId): void {
    this.refresh()
    const body = this.deps.getPlayerBody()
    if (body) this.deps.puff?.(body.position.clone().add(new THREE.Vector3(0, 1, 0)), memberColor(leader))
    if (prev !== 'player') {
      const npc = this.deps.npcSystem.getNPC(ALLY_DEFS[prev].npcId)
      if (npc) this.deps.puff?.(npc.position.clone().add(new THREE.Vector3(0, 1, 0)), memberColor('player'))
    }
    if (leader !== 'player') {
      const npc = this.deps.npcSystem.getNPC(ALLY_DEFS[leader].npcId)
      if (npc) this.deps.puff?.(npc.position.clone().add(new THREE.Vector3(0, 1, 0)), memberColor('player'))
    }
    this.deps.playSfx?.('confirm')
    const kit = leader === 'player'
      ? 'your own abilities'
      : ALLY_DEFS[leader].fieldAbilities.map(id => this.deps.abilities.getDefinition(id)?.name ?? id).join(', ')
    this.deps.toast(`${leader === 'player' ? 'You lead' : `${memberName(leader)} leads`} · ${kit}`, 'ok')
    this.hinted.clear()
    this.deps.onLeaderChanged?.(leader, prev)
  }

  private applyLooks(): void {
    const leader = this.suspended ? 'player' : this.deps.roster.getLeader()
    const body = this.deps.getPlayerBody()
    if (body) applyBodyLook(body, leader === 'player' ? null : ALLY_DEFS[leader].npcClass)
    for (const id of ALLY_IDS) {
      const npc = this.deps.npcSystem.getNPC(ALLY_DEFS[id].npcId)
      if (!npc) continue
      applyBodyLook(npc.model, id === leader ? null : ALLY_DEFS[id].npcClass)
    }
  }

  // ── Leader chip (right of the moon HUD; tap to cycle) ─────────────────────────────────────

  private buildChip(): void {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('aria-label', 'Switch party leader')
    b.style.cssText = [
      'position:fixed', 'top:calc(10px + env(safe-area-inset-top))', 'left:calc(50% + 36px)', 'z-index:1200',
      'display:none', 'align-items:center', 'gap:6px', 'padding:4px 12px 4px 8px', 'min-height:30px',
      'border-radius:16px', 'border:1px solid rgba(255,255,255,0.35)', 'background:rgba(10,14,24,0.62)',
      'color:#fff', 'font:600 12px/1 system-ui, sans-serif', 'letter-spacing:1px', 'cursor:pointer',
      'touch-action:manipulation', '-webkit-tap-highlight-color:transparent',
    ].join(';')
    b.addEventListener('pointerup', e => { e.preventDefault(); e.stopPropagation(); this.cycle(1, 'touch') })
    b.addEventListener('pointerdown', e => e.stopPropagation())
    document.body.appendChild(b)
    this.chip = b
  }

  private chipVisible = true
  /** main hides the chip in battle / dialogue / menus. */
  setChipVisible(visible: boolean): void {
    if (this.chipVisible === visible) return
    this.chipVisible = visible
    this.updateChip()
  }

  private updateChip(): void {
    const b = this.chip
    if (!b) return
    const candidates = this.deps.roster.getLeaderCandidates()
    const show = this.chipVisible && !this.suspended && candidates.length >= 2
    b.style.display = show ? 'flex' : 'none'
    if (!show) return
    const leader = this.deps.roster.getLeader()
    const dots = candidates.map(id =>
      `<span style="width:${id === leader ? 11 : 7}px;height:${id === leader ? 11 : 7}px;border-radius:50%;background:${memberColor(id)};` +
      `${id === leader ? 'box-shadow:0 0 6px ' + memberColor(id) + ';' : 'opacity:0.6;'}"></span>`).join('')
    b.innerHTML = `${dots}<span style="margin-left:4px;">${memberName(leader).toUpperCase()}</span><span style="opacity:0.7;">⇄</span>`
  }

  // ── "Ember could break this" hint ───────────────────────────────────────

  /** Call while exploring: suggests a swap when only another member can act on what's nearby. */
  update(dt: number): void {
    const field = this.deps.field
    if (!field) return
    this.hintTimer -= dt
    if (this.hintTimer > 0) return
    this.hintTimer = 0.5
    const pos = this.deps.getPlayerPosition()
    const roster = this.deps.roster
    const leader = roster.getLeader()
    const candidates = roster.getLeaderCandidates().filter(m => m !== leader && m !== 'player') as AllyId[]
    if (!candidates.length) return
    const now = performance.now()
    const mine = new Set(this.deps.abilities.getAvailable('field').map(d => d.id))
    for (const inst of field.all()) {
      // Level scenery (dead trees, water spots) is everywhere: no swap hints for it
      if (inst.hidden || inst.id.startsWith('env-') || inst.id.startsWith('fx-') || inst.root.position.distanceTo(pos) > 4.5) continue
      if ([...mine].some(v => field.reacts(inst, v))) continue
      for (const ally of candidates) {
        const verb = ALLY_DEFS[ally].fieldAbilities.find(v => field.reacts(inst, v))
        if (!verb) continue
        const last = this.hinted.get(inst.id) ?? -Infinity
        if (now - last < 25000) return
        this.hinted.set(inst.id, now)
        const verbName = this.deps.abilities.getDefinition(verb)?.name ?? verb
        const hint = field.hintFor(inst, verb) ?? verbName
        this.deps.toast(`${ALLY_DEFS[ally].name} could ${hint} (${verbName}) — O / RB / ⇄ to switch.`, 'info')
        return
      }
    }
  }
}
