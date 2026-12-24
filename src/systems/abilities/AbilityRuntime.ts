/**
 * AbilityRuntime — composition root for the ability system.
 *
 * Builds AbilitySystem + FieldInteractableSystem + ChoicePicker + AbilityHUD and
 * implements the FieldServices / FieldHooks adapters against the game's
 * concrete systems. Abilities are chosen from the tiered quick-menu ring
 * (InventoryDisplay) via `createQuickAbilitySource()`.
 */
import * as THREE from 'three'
import type { CollisionSystem } from '../CollisionSystem'
import type { ClimbSystem } from '../ClimbSystem'
import type { PlayerController } from '../PlayerController'
import type { NPCSystem } from '../NPCSystem'
import type { NPCAISystem } from '../NPCAISystem'
import type { BattleSystem } from '../BattleSystem'
import type { ItemSystem } from '../ItemSystem'
import type { PlayerStatsSystem } from '../PlayerStatsSystem'
import type { GUI } from 'three/examples/jsm/libs/lil-gui.module.min.js'
import { registerEditorPanel, addEditorPrintButton } from '../DebugGUIManager'
import { AbilitySystem, type FieldServices, type PartyMember, type PlayerAbilityModifiers } from './AbilitySystem'
import { FieldInteractableSystem, type Interactable } from './FieldInteractables'
import { ChoicePicker } from './ChoicePicker'
import { AbilityHUD } from './AbilityHUD'
import { CombatantStatus } from './StatusEffects'
import { pathLabel } from './AbilityCatalog'
import type { QuickAbilitySource } from '../InventoryDisplay'
import type { AbilityCastPresenter } from '../vfx/AbilityCastPresenter'
import type { VFXSystem } from '../vfx/VFXSystem'
import { SPELL_FAMILIES, SPELL_LEVELS } from '../vfx/spells/SpellEffects'
import type { SpellFamily, SpellLevel } from '../vfx/spells/SpellTypes'
import type { Element } from './AbilityTypes'

export interface AbilityRuntimeDeps {
  scene: THREE.Scene
  collision: CollisionSystem
  climb: ClimbSystem | null
  player: PlayerController
  npcs: NPCSystem
  ai: NPCAISystem
  battle: BattleSystem
  items: ItemSystem
  stats: PlayerStatsSystem
  /** Ocean surface height; the beach sand band sits just above it. */
  oceanLevel: number
}

/** Player mesh origin (capsule centre) above the feet; same value as BattleSystem. */
const PLAYER_HALF_HEIGHT = 0.9

const ELEMENT_COLORS: Record<Element, number> = {
  earth: 0xd9a85b, water: 0x6fc8ff, fire: 0xff7a3d, wind: 0xb9f27a, neutral: 0xeeeeff,
}

interface Transport { from: THREE.Vector3; to: THREE.Vector3; t: number; duration: number; arc: number }
interface Burst { mesh: THREE.Mesh; t: number }

export class AbilityRuntime {
  readonly abilities: AbilitySystem
  readonly field: FieldInteractableSystem
  /** Destination chooser (Teleport). Navigated with ←/→ and the universal confirm. */
  readonly picker: ChoicePicker
  readonly hud: AbilityHUD
  private deps: AbilityRuntimeDeps
  private retreatPoint: THREE.Vector3
  private concealed = false
  private encounterRate = 1
  private transport: Transport | null = null
  private bursts: Burst[] = []
  private presenter: AbilityCastPresenter | null = null
  private vfx: VFXSystem | null = null
  private fieldCasting = false
  private burstGeo = new THREE.SphereGeometry(1, 16, 12)

  /** Tunables exposed in the debug editor. */
  readonly runtimeConfig = {
    /** Beach ground (just above the ocean) counts as sand for the Sand ability. */
    beachCountsAsSand: true,
    beachBandMin: 0.2,
    beachBandMax: 1.6,
    lashDuration: 1.1,
  }

  constructor(deps: AbilityRuntimeDeps) {
    this.deps = deps
    this.abilities = new AbilitySystem()
    this.retreatPoint = deps.player.getPosition().clone()

    this.field = new FieldInteractableSystem(deps.scene, deps.collision, deps.climb, {
      getPlayerPosition: () => deps.player.getPosition().clone(),
      getPlayerFacing: () => this.facing(),
      grantItem: (id, qty) => deps.items.addItem(id, qty),
      transportPlayer: (to, duration, arc) => {
        this.transport = { from: deps.player.getPosition().clone(), to: to.clone(), t: 0, duration, arc }
      },
      isSandMode: () => this.abilities.isEffectActive('sand'),
    })

    this.picker = new ChoicePicker()
    this.hud = new AbilityHUD(this.abilities)

    const status = new CombatantStatus()
    const leader: PartyMember = {
      id: 'player', name: 'Player', side: 'ally', element: 'neutral', status,
      getHP: () => deps.stats.getHP(),
      getMaxHP: () => deps.stats.getMaxHP(),
      isDown: () => deps.stats.getHP() <= 0,
      setHP: v => deps.stats.setHP(Math.max(0, Math.min(deps.stats.getMaxHP(), Math.round(v)))),
    }
    this.abilities.addPartyMember(leader)
    this.abilities.setField(this.field, this.buildServices())
    deps.battle.setAbilitySystem(this.abilities)

    this.abilities.onEvent(e => {
      if (e.type === 'cast' && e.context === 'field') {
        this.hud.toast(e.result.messages.join(' '), e.result.ok ? 'ok' : 'fail')
      }
    })
  }

  // ── Adapters ────────────────────────────────────────────────────────────

  private facing(): THREE.Vector3 {
    const yaw = this.deps.player.getFacingYaw()
    return new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
  }

  private applyEncounterState(): void {
    const mult = this.concealed ? 0 : this.encounterRate
    this.deps.ai.setAwarenessMultiplier(mult)
    this.deps.battle.setEncounterModifiers(this.concealed, this.encounterRate)
  }

  private buildServices(): FieldServices {
    const d = this.deps
    return {
      getPlayerPosition: () => d.player.getPosition().clone(),
      getPlayerFacing: () => this.facing(),
      setPlayerPosition: p => d.player.setPosition(p),
      isPlayerMoving: () => d.player.isMoving(),
      isSwimming: () => d.player.isSwimming(),
      setPlayerModifiers: (mods: PlayerAbilityModifiers) => d.player.setAbilityModifiers(mods),
      setConcealed: c => { this.concealed = c; this.applyEncounterState() },
      setEncounterRate: m => { this.encounterRate = m; this.applyEncounterState() },
      findNearestNPC: range => {
        const p = d.player.getPosition()
        let best: { id: string; position: THREE.Vector3; hostile: boolean; behaviour?: string } | null = null
        let bestDist = Infinity
        for (const npc of d.npcs.getNPCsInRadius(p, range)) {
          const dist = npc.position.distanceTo(p)
          if (dist < bestDist) {
            bestDist = dist
            best = { id: npc.id, position: npc.position.clone(), hostile: d.npcs.isHostile(npc.id), behaviour: d.ai.getBehaviour(npc.id) }
          }
        }
        return best
      },
      sleepNPC: (id, seconds) => {
        d.ai.sleepNPC(id, seconds)
        d.npcs.setInteractionCooldown(id, seconds * 1000)
      },
      getRetreatPoint: () => this.retreatPoint.clone(),
      pickDestination: (title, options, cb) => this.picker.open(title, options, cb),
      isOnSand: pos => {
        if (!this.runtimeConfig.beachCountsAsSand || d.player.isSwimming()) return false
        const g = d.collision.getGroundHeight(pos.x, pos.z)
        return g >= d.oceanLevel + this.runtimeConfig.beachBandMin && g <= d.oceanLevel + this.runtimeConfig.beachBandMax
      },
      notify: msg => this.hud.toast(msg, 'info'),
      // The cast presenter already plays a GLSL impact — only fall back to the plain burst without it.
      burst: (pos, element) => { if (!this.presenter) this.spawnBurst(pos, element) },
    }
  }

  private spawnBurst(pos: THREE.Vector3, element: Element): void {
    const mat = new THREE.MeshBasicMaterial({ color: ELEMENT_COLORS[element], transparent: true, opacity: 0.6, depthWrite: false })
    const mesh = new THREE.Mesh(this.burstGeo, mat)
    mesh.position.copy(pos)
    mesh.scale.setScalar(0.1)
    this.deps.scene.add(mesh)
    this.bursts.push({ mesh, t: 0 })
  }

  // ── Public API (main.ts) ────────────────────────────────────────────────

  /** True while the destination chooser is up (world frozen, confirm routed to it). */
  isPickerOpen(): boolean {
    return this.picker.isOpen()
  }

  /** Adapter consumed by the quick-menu ring's Abilities tier. */
  createQuickAbilitySource(): QuickAbilitySource {
    const a = this.abilities
    return {
      list: context => a.getAvailable(context).map(def => ({
        id: def.id,
        name: def.name,
        icon: def.icon,
        color: ELEMENT_COLORS[def.element],
        cost: def.cost,
        summary: a.describeFor(def, context),
        blockedReason: a.checkUsable(def.id, context),
      })),
      castField: id => this.castFieldPresented(id),
      getEPLabel: () => {
        const lead = a.getFieldLeaderId()
        const who = lead ? `${a.getPartyMember(lead)?.name ?? lead} · ` : ''
        return `${who}EP ${a.getFieldEP()}/${a.getFieldMaxEP()}`
      },
    }
  }

  cast(id: string): boolean {
    if (this.deps.battle.isBattleActive()) return this.deps.battle.castBattleAbility(id)
    return this.castFieldPresented(id).ok
  }

  /** Shared cast choreography (same as battle): concentrate → release VFX → impact resolves the verb. */
  setCastPresenter(presenter: AbilityCastPresenter, vfx?: VFXSystem): void {
    this.presenter = presenter
    this.vfx = vfx ?? null
  }

  /** Debug: play an ability's cast + VFX at the nearest NPC (or 4 m ahead) without resolving it. */
  previewVFX(id: string, loop: 'battle' | 'field'): void {
    const def = this.abilities.getDefinition(id)
    if (!def || !this.presenter) return
    const player = this.deps.player
    const pos = player.getMesh().position.clone()
    const npc = this.deps.npcs.getNPCsInRadius(pos, 12)[0]
    const target = npc ? npc.position.clone() : pos.clone().addScaledVector(this.facing(), 4)
    target.y += 1.0
    player.faceTowards(target)
    this.presenter.presentSpell({
      def, loop, casterPos: pos, casterGroundY: this.casterGroundY(), facing: this.facing(), targets: [target], onImpact: () => {},
    })
  }

  /** Debug: play one layered spell effect (any family and level) 4 m ahead, without a cast. */
  previewSpell(family: SpellFamily, level: SpellLevel): void {
    const feet = this.deps.player.getMesh().position.clone().setY(this.casterGroundY())
    const facing = this.facing()
    const ground = feet.clone().addScaledVector(facing, 4)
    this.vfx?.spells.play({ family, level }, [{
      hands: feet.clone().addScaledVector(facing, 0.45).setY(feet.y + 1.3), ground, chest: ground.clone().setY(ground.y + 1),
    }])
  }

  /** The player mesh origin is the capsule centre; spells need the ground under it. */
  private casterGroundY(): number {
    return this.deps.player.getMesh().position.y - PLAYER_HALF_HEIGHT
  }

  /** True while a field cast animation is playing (movement locked). */
  isCasting(): boolean {
    return this.fieldCasting
  }

  /**
   * Field cast with animation: face the target, play the spell choreography,
   * and resolve castInField() at the impact beat. Casts that would fail outright
   * (blocked / no target) resolve immediately so the failure toast shows at once.
   */
  /** Field target mode: cast `id` on the targets the player picked (animated). */
  castFieldOn(id: string, targets: Interactable[]): { ok: boolean; message: string } {
    return this.castFieldPresented(id, targets)
  }

  private castFieldPresented(id: string, targets?: Interactable[]): { ok: boolean; message: string } {
    const a = this.abilities
    if (this.fieldCasting) return { ok: false, message: '' }
    const def = a.getDefinition(id)
    const preview = this.presenter ? a.previewFieldTarget(id, targets) : null
    if (!def || !preview || !this.presenter) {
      const res = a.castInField(id, targets)
      return { ok: res.ok, message: res.messages.join(' ') }
    }
    const player = this.deps.player
    if (preview.points[0]) player.faceTowards(preview.points[0])
    this.fieldCasting = true
    player.setCastLock(true)
    const unlock = () => {
      this.fieldCasting = false
      player.setCastLock(false)
    }
    this.presenter.presentSpell({
      def,
      loop: 'field',
      casterPos: player.getMesh().position.clone(),
      facing: this.facing(),
      targets: preview.self ? [] : preview.points,
      targetHeight: preview.height,
      casterGroundY: this.casterGroundY(),
      onImpact: () => { a.castInField(id, targets) },
      onDone: unlock,
    })
    return { ok: true, message: '' }
  }

  setRetreatPoint(p: THREE.Vector3): void {
    this.retreatPoint.copy(p)
  }

  /** `exploring` = no dialogue/battle/menu modal is active. */
  update(dt: number, exploring: boolean): void {
    this.field.update(dt)
    if (exploring) this.abilities.updateField(dt)
    this.hud.setVisible(exploring || this.picker.isOpen())
    if (exploring) this.hud.update(dt)

    if (this.transport) {
      const tr = this.transport
      tr.t = Math.min(1, tr.t + dt / tr.duration)
      const p = tr.from.clone().lerp(tr.to, tr.t)
      p.y += Math.sin(tr.t * Math.PI) * tr.arc
      this.deps.player.setPosition(p)
      if (tr.t >= 1) this.transport = null
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]
      b.t += dt / 0.5
      b.mesh.scale.setScalar(0.1 + b.t * 1.6)
      ;(b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - b.t)
      if (b.t >= 1) {
        this.deps.scene.remove(b.mesh)
        ;(b.mesh.material as THREE.Material).dispose()
        this.bursts.splice(i, 1)
      }
    }
  }

  spawnTestCourse(): number {
    const origin = this.deps.player.getPosition().clone()
    return this.field.spawnTestCourse(origin, this.facing()).length
  }

  /** Console helpers: castAbility, listAbilities, spawnAbilityTestCourse, … */
  installWindowHelpers(): void {
    const w = window as any
    w.abilities = this.abilities
    w.fieldInteractables = this.field
    w.castAbility = (id: string) => this.cast(id)
    w.listAbilities = (context?: 'battle' | 'field') => {
      const rows = this.abilities.getAllDefinitions()
        .filter(d => !context || (context === 'battle' ? d.battle : d.field))
        .map(d => ({ id: d.id, name: d.name, path: pathLabel(d.path), overlap: d.overlap, cost: d.cost, learned: this.abilities.isLearned(d.id) }))
      console.table(rows)
      return rows.length
    }
    w.previewSpell = (family: SpellFamily, level: SpellLevel = 1) => this.previewSpell(family, level)
    w.spawnAbilityTestCourse = () => this.spawnTestCourse()
    w.clearAbilityTestCourse = () => this.clearTestCourse()
  }

  clearTestCourse(): void {
    for (const inst of this.field.all().filter(i => i.id.startsWith('tc-'))) this.field.remove(inst.id)
  }

  /** "Abilities" panel in the docked debug editor. */
  registerDebugPanel(): void {
    const a = this.abilities
    registerEditorPanel({
      id: 'abilities',
      label: 'Abilities',
      icon: '✨',
      dock: 'right',
      sections: [
        {
          id: 'abilities-resources',
          build: (gui: GUI) => {
            const f = gui.addFolder('Resources & Rules')
            const live = { ep: a.getEP(), refill: () => { a.setEP(a.getMaxEP()); live.ep = a.getEP() } }
            f.add(a.config, 'maxEp', 5, 99, 1).name('Max EP')
            f.add(live, 'ep', 0, 99, 1).name('EP').listen().onChange((v: number) => a.setEP(v))
            f.add(live, 'refill').name('Refill EP')
            f.add(a.config, 'epRegenPerSecond', 0, 5, 0.1).name('EP regen / s (walking)')
            f.add(a.config, 'fieldPoisonInterval', 1, 20, 0.5).name('Field poison interval')
            f.add(a.config, 'hintRange', 1, 15, 0.5).name('Hint range')
            f.add(a.config, 'enemyAfflictChance', 0, 1, 0.01).name('Enemy affliction chance')
            f.add(a.config, 'chargeMax', 1, 9, 1).name('Summon charge max')
            f.add(a.config, 'consumeOnMiss').name('Spend EP on miss')
            const charges = { earth: 0, water: 0, fire: 0, wind: 0 }
            for (const el of ['earth', 'water', 'fire', 'wind'] as const) {
              f.add(charges, el, 0, 9, 1).name(`Charge: ${el}`).onChange((v: number) => a.setCharge(el, v))
            }
            const rt = gui.addFolder('Field runtime')
            rt.add(this.runtimeConfig, 'beachCountsAsSand').name('Beach counts as sand')
            rt.add(this.runtimeConfig, 'beachBandMin', -1, 3, 0.1).name('Beach band min (above ocean)')
            rt.add(this.runtimeConfig, 'beachBandMax', -1, 5, 0.1).name('Beach band max (above ocean)')
            addEditorPrintButton(f, 'Ability Config', () => ({ ...a.config, runtime: this.runtimeConfig }))
            setInterval(() => { live.ep = a.getEP() }, 500)
          },
        },
        {
          id: 'abilities-catalog',
          build: (gui: GUI) => {
            const f = gui.addFolder('Catalog')
            const ids = a.getAllDefinitions().map(d => d.id)
            const pick = { id: ids[0] ?? '', name: a.getDefinition(ids[0] ?? '')?.name ?? '' }
            f.add(pick, 'id', ids).name('Ability').onChange((id: string) => { pick.name = a.getDefinition(id)?.name ?? '' })
            f.add(pick, 'name').name('Display name').listen().onFinishChange((n: string) => a.rename(pick.id, n))
            f.add({ cast: () => this.cast(pick.id) }, 'cast').name('Cast (current context)')
            f.add({ learn: () => a.learn(pick.id) }, 'learn').name('Learn')
            f.add({ forget: () => a.forget(pick.id) }, 'forget').name('Forget')
            f.add({ all: () => a.learnAll() }, 'all').name('Learn all')
            f.add({ reset: () => a.resetLearned() }, 'reset').name('Reset to starter set')
            f.add({ print: () => a.printState() }, 'print').name('Print state')
            addEditorPrintButton(f, 'Ability Catalog', () => a.getAllDefinitions().map(d => ({
              id: d.id, name: d.name, nameStatus: d.nameStatus, path: d.path.join('/'), overlap: d.overlap, cost: d.cost,
            })))
          },
        },
        {
          id: 'abilities-vfx',
          build: (gui: GUI) => {
            const f = gui.addFolder('Cast & VFX')
            const ids = a.getAllDefinitions().map(d => d.id)
            const pick = { id: ids[0] ?? '', loop: 'battle' as 'battle' | 'field' }
            f.add(pick, 'id', ids).name('Ability')
            f.add(pick, 'loop', ['battle', 'field']).name('Look (loop)')
            f.add({ play: () => this.previewVFX(pick.id, pick.loop) }, 'play').name('Preview at nearest NPC')
            const spell = { family: SPELL_FAMILIES[0], level: 1 as SpellLevel }
            const sf = f.addFolder('Spell effects')
            sf.add(spell, 'family', SPELL_FAMILIES).name('Magic type')
            sf.add(spell, 'level', [...SPELL_LEVELS]).name('Level')
            sf.add({ play: () => this.previewSpell(spell.family, spell.level) }, 'play').name('Play 4 m ahead')
            if (this.vfx) f.add(this.vfx, 'intensity', 0, 3, 0.05).name('VFX intensity')
            if (this.presenter) {
              const t = this.presenter.timings
              const tf = f.addFolder('Cast timings (s)')
              for (const key of Object.keys(t) as Array<keyof typeof t>) tf.add(t, key, 0, 2, 0.01).name(key)
              addEditorPrintButton(tf, 'Cast Timings', () => ({ ...t }))
            }
            f.add(this.deps.battle, 'deathHoldSeconds', 0, 3, 0.05).name('Battle death hold (s)')
          },
        },
        {
          id: 'abilities-field',
          build: (gui: GUI) => {
            const f = gui.addFolder('Field Interactables')
            f.add({ spawn: () => this.spawnTestCourse() }, 'spawn').name('Spawn test course here')
            f.add({ clear: () => this.clearTestCourse() }, 'clear').name('Clear test course')
            f.add({ retreat: () => this.setRetreatPoint(this.deps.player.getPosition()) }, 'retreat').name('Set Retreat point here')
            addEditorPrintButton(f, 'Interactable Specs', () => this.field.exportSpecs())
          },
        },
      ],
    })
  }
}
