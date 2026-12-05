/**
 * SavePointSystem — places the white Keeper (talk-only save point) by player
 * location and progression. See docs/SAVE_SYSTEM.md.
 *
 * Anchors come from src/config/save-points.json. Each has an optional
 * `unlock` rule (flag / quest stage / recruited ally / party size / level).
 * Once a second the Keeper picks the nearest unlocked anchor to the player and
 * moves there — but only while it is out of view (far away or behind the
 * camera), with a hologram fade so it never pops in front of you.
 *
 * The Keeper is not registered with NPCAISystem: it never wanders, socialises,
 * clusters or fights. It turns to face the player when close.
 */
import * as THREE from 'three'
import type { NPCSystem } from '../NPCSystem'
import { KeeperEffects, type HologramHandle } from './KeeperEffects'

export const KEEPER_NPC_ID = 'keeper'

export type AnchorUnlock =
  | null
  | { flag: string }
  | { quest: [string, number] }
  | { recruited: string }
  | { partySize: number }
  | { level: number }

export interface SaveAnchor {
  id: string
  label: string
  x: number
  z: number
  unlock: AnchorUnlock
}

export interface SavePointConfig {
  keeper: { relocateDistance: number; visitRadius: number }
  anchors: SaveAnchor[]
}

export interface SavePointDeps {
  scene: THREE.Scene
  npcSystem: NPCSystem
  config: SavePointConfig
  /** Snap a spot to dry ground (main.findDryGround). */
  groundAt(x: number, z: number): THREE.Vector3
  getPlayerPosition(): THREE.Vector3
  getCamera(): THREE.Camera
  hasFlag(name: string): boolean
  questStage(id: string): number
  isRecruited(id: string): boolean
  partySize(): number
  level(): number
  hologram: HologramHandle | null
}

export class SavePointSystem {
  private anchors: SaveAnchor[]
  private currentId: string | null = null
  private visited = new Set<string>()
  private effects: KeeperEffects | null = null
  private thinkTimer = 0
  private forced: string | null = null
  private ready = false

  constructor(private deps: SavePointDeps) {
    this.anchors = deps.config.anchors.map(a => ({ ...a }))
  }

  /** Spawn the Keeper at the best anchor for the current progress. */
  async spawn(): Promise<void> {
    const first = this.pickAnchor() ?? this.anchors[0]
    const pos = this.deps.groundAt(first.x, first.z)
    const npc = await this.deps.npcSystem.spawn(
      { id: KEEPER_NPC_ID, npcClass: 'white', position: pos, rotation: Math.PI },
      ['talking', 'wave', 'interact'],
    )
    this.currentId = first.id
    this.effects = new KeeperEffects(this.deps.scene, npc.model, this.deps.hologram)
    this.ready = true
    console.log(`💾 Keeper at "${first.label}" (${pos.x.toFixed(1)}, ${pos.z.toFixed(1)})`)
  }

  getEffects(): KeeperEffects | null { return this.effects }

  getCurrentAnchor(): SaveAnchor | null {
    return this.anchors.find(a => a.id === this.currentId) ?? null
  }

  getAnchors(): readonly SaveAnchor[] { return this.anchors }

  isUnlocked(a: SaveAnchor): boolean {
    const u = a.unlock
    if (!u) return true
    const d = this.deps
    if ('flag' in u) return d.hasFlag(u.flag)
    if ('quest' in u) return d.questStage(u.quest[0]) >= u.quest[1]
    if ('recruited' in u) return d.isRecruited(u.recruited)
    if ('partySize' in u) return d.partySize() >= u.partySize
    if ('level' in u) return d.level() >= u.level
    return true
  }

  /** Nearest unlocked anchor to the player (or the forced one). */
  private pickAnchor(): SaveAnchor | null {
    if (this.forced) {
      const f = this.anchors.find(a => a.id === this.forced)
      if (f) return f
    }
    const p = this.deps.getPlayerPosition()
    let best: SaveAnchor | null = null
    let bestD = Infinity
    for (const a of this.anchors) {
      if (!this.isUnlocked(a)) continue
      const d = Math.hypot(a.x - p.x, a.z - p.z)
      if (d < bestD) { bestD = d; best = a }
    }
    return best
  }

  private keeper() { return this.deps.npcSystem.getNPC(KEEPER_NPC_ID) }

  /** True when the player could see the Keeper move. */
  private inView(pos: THREE.Vector3): boolean {
    const player = this.deps.getPlayerPosition()
    if (pos.distanceTo(player) > this.deps.config.keeper.relocateDistance) return false
    const cam = this.deps.getCamera()
    const toKeeper = pos.clone().sub(cam.position)
    const fwd = new THREE.Vector3()
    cam.getWorldDirection(fwd)
    return toKeeper.dot(fwd) > 0
  }

  /** Move the Keeper to `anchor` (with the hologram fade unless `instant`). */
  private moveTo(anchor: SaveAnchor, instant = false): void {
    const npc = this.keeper()
    if (!npc) return
    this.currentId = anchor.id
    const place = () => {
      const pos = this.deps.groundAt(anchor.x, anchor.z)
      npc.position.copy(pos)
      npc.model.position.copy(pos)
    }
    if (instant || !this.effects) place()
    else this.effects.relocate(place)
    console.log(`💾 Keeper → "${anchor.label}"`)
  }

  /** Talking state drives the halo; dialogue camera needs the Keeper still. */
  setTalking(talking: boolean): void { this.effects?.setTalking(talking) }

  burst(): void { this.effects?.burst() }

  update(dt: number, exploring: boolean): void {
    if (!this.ready) return
    this.effects?.update(dt)
    const npc = this.keeper()
    if (!npc) return

    // Face the player when close (no AI state for the Keeper).
    const player = this.deps.getPlayerPosition()
    const dx = player.x - npc.position.x
    const dz = player.z - npc.position.z
    const dist = Math.hypot(dx, dz)
    if (dist < 6 && dist > 0.2) {
      const target = Math.atan2(dx, dz)
      let delta = target - npc.rotation
      delta = Math.atan2(Math.sin(delta), Math.cos(delta))
      npc.rotation += delta * Math.min(1, dt * 4)
    }
    if (dist < this.deps.config.keeper.visitRadius && this.currentId) this.visited.add(this.currentId)

    if (!exploring) return
    this.thinkTimer -= dt
    if (this.thinkTimer > 0) return
    this.thinkTimer = 1
    const want = this.pickAnchor()
    if (!want || want.id === this.currentId) return
    if (!this.inView(npc.position) && !this.inView(new THREE.Vector3(want.x, npc.position.y, want.z))) this.moveTo(want)
  }

  // ── Save participant ─────────────────────────────────────────────────────

  exportState(): { visited: string[]; current: string | null } {
    return { visited: [...this.visited], current: this.currentId }
  }

  importState(s: { visited?: string[]; current?: string | null } | null | undefined): void {
    this.visited = new Set(s?.visited ?? [])
    this.forced = null
    const want = this.anchors.find(a => a.id === s?.current && this.isUnlocked(a)) ?? this.pickAnchor()
    if (want) this.moveTo(want, true)
  }

  reset(): void {
    this.visited.clear()
    this.forced = null
    const want = this.pickAnchor()
    if (want) this.moveTo(want, true)
  }

  // ── Authoring (console / debug editor) ──────────────────────────────────

  describe(): string {
    return this.anchors.map(a =>
      `${a.id === this.currentId ? '▶' : ' '} ${a.id.padEnd(12)} ${a.label.padEnd(22)} (${a.x}, ${a.z}) ` +
      `${this.isUnlocked(a) ? 'unlocked' : 'locked  '} ${this.visited.has(a.id) ? '· visited' : ''} ${JSON.stringify(a.unlock)}`,
    ).join('\n')
  }

  /** Force the Keeper to an anchor (null releases it back to automatic). */
  force(id: string | null): string {
    if (id === null) { this.forced = null; return 'Keeper placement: automatic.' }
    const a = this.anchors.find(x => x.id === id)
    if (!a) return `Unknown anchor "${id}". Try: ${this.anchors.map(x => x.id).join(', ')}`
    this.forced = id
    this.moveTo(a, true)
    return `Keeper forced to ${a.label}. keeperGo(null) to release.`
  }

  /**
   * Put anchor `id` at the player's position (new anchors are unlocked from the
   * start). Returns the JSON line to paste into src/config/save-points.json.
   */
  setAnchorHere(id: string, label?: string): string {
    const p = this.deps.getPlayerPosition()
    const x = +p.x.toFixed(1)
    const z = +p.z.toFixed(1)
    let a = this.anchors.find(x => x.id === id)
    if (a) { a.x = x; a.z = z; if (label) a.label = label }
    else { a = { id, label: label ?? id, x, z, unlock: null }; this.anchors.push(a) }
    this.forced = id
    this.moveTo(a, true)
    return JSON.stringify(a)
  }

  exportConfigJSON(): string {
    return JSON.stringify({ keeper: this.deps.config.keeper, anchors: this.anchors }, null, 2)
  }
}
