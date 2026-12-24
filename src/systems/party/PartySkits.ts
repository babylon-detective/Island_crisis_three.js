/**
 * Party skits — "where to next?" conversations.
 *
 * Gamepad Select, keyboard T or the 💬 chip (touch / mouse) plays the first
 * skit in src/config/party-skits.json whose conditions match the game state,
 * so the party always talks about the next objective (recruiting, Sol's hunt,
 * a trial…). The scene runs through the regular dialogue box and camera
 * (DialogueManager.startSkit): the camera moves to each speaker in turn. The
 * same control skips it. Played skits are remembered in GameFlags
 * (`skit:<id>`); the chip shows a dot while the current skit is unheard.
 */
import * as THREE from 'three'
import { DialogueManager, type DialogueNode } from '../DialogueSystem'
import type { NPCSystem } from '../NPCSystem'
import type { PlayerController } from '../PlayerController'
import type { GameFlags } from '../GameFlags'
import type { CharacterAnimationSystem } from '../CharacterAnimationSystem'
import type { InputTraceSource } from '../InputTrace'
import { ALLY_DEFS, ALLY_IDS, memberName, type AllyId, type PartyRoster } from './PartyRoster'

export interface SkitCondition {
  recruited?: AllyId[]
  notRecruited?: AllyId[]
  following?: AllyId[]
  trialDone?: AllyId[]
  trialNotDone?: AllyId[]
  quest?: Record<string, number>
  questAtLeast?: Record<string, number>
  flag?: string[]
  notFlag?: string[]
}

export interface SkitLine {
  speaker: 'player' | AllyId
  text: string
}

export interface SkitDef {
  id: string
  when: SkitCondition
  lines: SkitLine[]
}

export interface PartySkitDeps {
  roster: PartyRoster
  flags: GameFlags
  dialogue: DialogueManager
  npcSystem: NPCSystem
  player: PlayerController
  charAnim: CharacterAnimationSystem
  /** True when the trial for this ally is solved (its orb taken). */
  isTrialDone: (id: AllyId) => boolean
  /** Text tokens ({kills}, {need}, …). */
  tokens: () => Record<string, string>
  /** Field free (no battle, dialogue, menu, picker, pause…). */
  isFieldFree: () => boolean
  playSfx?: (id: 'click' | 'dud') => void
}

/** Allies further than this (m) are not part of the conversation. */
const SPEAK_RANGE = 22

export class PartySkits {
  private chip: HTMLButtonElement | null = null
  private chipDot: HTMLSpanElement | null = null
  private chipShown = false
  private chipPlaying = false
  private lastDotKey = ''

  constructor(private skits: SkitDef[], private deps: PartySkitDeps) {
    this.buildChip()
  }

  // ── Selection ──────────────────────────────────────────────────────────

  private matches(c: SkitCondition): boolean {
    const { roster, flags } = this.deps
    const all = <T>(xs: T[] | undefined, f: (x: T) => boolean) => (xs ?? []).every(f)
    return all(c.recruited, id => roster.isRecruited(id)) &&
      all(c.notRecruited, id => !roster.isRecruited(id)) &&
      all(c.following, id => roster.isFollowing(id)) &&
      all(c.trialDone, id => this.deps.isTrialDone(id)) &&
      all(c.trialNotDone, id => !this.deps.isTrialDone(id)) &&
      all(Object.entries(c.quest ?? {}), ([q, v]) => flags.getQuestStage(q) === v) &&
      all(Object.entries(c.questAtLeast ?? {}), ([q, v]) => flags.getQuestStage(q) >= v) &&
      all(c.flag, f => flags.hasFlag(f)) &&
      all(c.notFlag, f => !flags.hasFlag(f))
  }

  /** Allies close enough (and travelling with the player) to speak. */
  private presentAllies(): Set<AllyId> {
    const p = this.deps.player.getPosition()
    const out = new Set<AllyId>()
    for (const id of ALLY_IDS) {
      if (!this.deps.roster.isFollowing(id)) continue
      const npc = this.deps.npcSystem.getNPC(ALLY_DEFS[id].npcId)
      if (npc && npc.position.distanceTo(p) <= SPEAK_RANGE) out.add(id)
    }
    return out
  }

  /** The skit to play now and its spoken lines (lines of absent allies dropped). */
  private pick(): { def: SkitDef; lines: SkitLine[] } | null {
    const present = this.presentAllies()
    for (const def of this.skits) {
      if (!this.matches(def.when)) continue
      const lines = def.lines.filter(l => l.speaker === 'player' || present.has(l.speaker))
      if (lines.length > 0) return { def, lines }
    }
    return null
  }

  // ── Playback ───────────────────────────────────────────────────────────

  /** Select / T / chip: play the current skit, or skip the one playing. */
  toggle(source: InputTraceSource): boolean {
    if (this.deps.dialogue.isSkitActive()) {
      this.deps.dialogue.endDialogue()
      return true
    }
    if (!this.deps.isFieldFree()) return false
    const picked = this.pick()
    if (!picked) { this.deps.playSfx?.('dud'); return false }
    const ok = this.play(picked.def, picked.lines)
    console.log(`💬 Skit ${picked.def.id} ${ok ? 'started' : 'blocked'} (${source})`)
    return ok
  }

  private play(def: SkitDef, lines: SkitLine[]): boolean {
    const tokens = this.deps.tokens()
    const fill = (t: string) => t.replace(/\{(\w+)\}/g, (m, k) => tokens[k] ?? m)
    const focusOf = (l: SkitLine) => (l.speaker === 'player' ? 'player' : ALLY_DEFS[l.speaker].npcId)
    const nodes: DialogueNode[] = lines.map((l, i) => ({
      id: `l${i}`,
      text: fill(l.text),
      speaker: l.speaker === 'player' ? 'You' : memberName(l.speaker),
      choices: [],
      focusId: focusOf(l),
      next: i + 1 < lines.length ? `l${i + 1}` : undefined,
      isTerminal: i + 1 >= lines.length,
    }))
    const tree = DialogueManager.createTree(`skit-${def.id}`, 'l0', nodes)

    // Gather the speakers: allies stop and face the player, the player faces them.
    const player = this.deps.player
    const pp = player.getPosition()
    const centre = new THREE.Vector3()
    let n = 0
    for (const l of lines) {
      if (l.speaker === 'player') continue
      const npc = this.deps.npcSystem.getNPC(ALLY_DEFS[l.speaker].npcId)
      if (!npc) continue
      npc.velocity.set(0, 0, 0)
      npc.animParams.speed = 0
      npc.rotation = Math.atan2(pp.x - npc.position.x, pp.z - npc.position.z)
      try { this.deps.charAnim.crossfadeTo(npc.id, 'idle', 0.2) } catch (_) { /* clip missing */ }
      centre.add(npc.position)
      n++
    }
    if (n > 0) player.faceTowards(centre.divideScalar(n))

    const resolve = (id: string) => {
      if (id === 'player') {
        const pos = player.getPosition()
        pos.y -= player.getConfig().height * 0.5
        return { position: pos, rotation: player.getFacingYaw() }
      }
      const npc = this.deps.npcSystem.getNPC(id)
      return npc ? { position: npc.position.clone(), rotation: npc.rotation } : null
    }
    const ok = this.deps.dialogue.startSkit(tree, resolve, () => {
      this.deps.flags.setFlag(`skit:${def.id}`)
      this.refreshChip(true)
    })
    if (ok) this.deps.playSfx?.('click')
    return ok
  }

  // ── Chip (top bar, left of the moon) ───────────────────────────────────

  private buildChip(): void {
    if (typeof document === 'undefined') return
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('aria-label', 'Party talk: where to next?')
    b.style.cssText = [
      'position:fixed', 'top:calc(10px + env(safe-area-inset-top))', 'right:calc(50% + 36px)', 'z-index:1200',
      'display:none', 'align-items:center', 'gap:6px', 'padding:4px 12px', 'min-height:30px',
      'border-radius:16px', 'border:1px solid rgba(255,255,255,0.35)', 'background:rgba(10,14,24,0.62)',
      'color:#fff', 'font:600 14px/1 system-ui, sans-serif', 'cursor:pointer',
      'touch-action:manipulation', '-webkit-tap-highlight-color:transparent',
    ].join(';')
    b.appendChild(document.createTextNode('💬'))
    const dot = document.createElement('span')
    dot.style.cssText = 'position:absolute;top:3px;right:5px;width:8px;height:8px;border-radius:50%;background:#ffd866;' +
      'box-shadow:0 0 6px #ffd866;display:none;'
    b.appendChild(dot)
    b.addEventListener('pointerup', e => { e.preventDefault(); e.stopPropagation(); this.toggle('touch') })
    b.addEventListener('pointerdown', e => e.stopPropagation())
    b.addEventListener('mousedown', e => e.stopPropagation())
    document.body.appendChild(b)
    this.chip = b
    this.chipDot = dot
  }

  /** Per frame: the chip shows in the free field; its dot marks an unheard skit. */
  update(): void {
    const playing = this.deps.dialogue.isSkitActive()
    // Also shown while a skit plays (above the dialogue overlay) so a tap skips it
    const show = this.deps.isFieldFree() || playing
    if (this.chip) {
      if (show !== this.chipShown) {
        this.chipShown = show
        this.chip.style.display = show ? 'flex' : 'none'
      }
      if (playing !== this.chipPlaying) {
        this.chipPlaying = playing
        this.chip.style.zIndex = playing ? '12150' : '1200'
        this.chip.firstChild!.textContent = playing ? '⏭' : '💬'
        if (this.chipDot && playing) this.chipDot.style.display = 'none'
      }
    }
    if (show && !playing) this.refreshChip(false)
  }

  private refreshChip(force: boolean): void {
    if (!this.chipDot) return
    const picked = this.pick()
    const key = picked ? picked.def.id : ''
    if (!force && key === this.lastDotKey) return
    this.lastDotKey = key
    const unheard = !!picked && !this.deps.flags.hasFlag(`skit:${picked.def.id}`)
    this.chipDot.style.display = unheard ? 'block' : 'none'
  }

  /** Console helper: which skit would play now. */
  describe(): string {
    const picked = this.pick()
    return picked ? `${picked.def.id} (${picked.lines.length} lines)` : 'none'
  }
}
