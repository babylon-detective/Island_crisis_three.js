/**
 * AbilitySystem — one ability vocabulary, two gameplay loops.
 *
 *   castInBattle(id, ctx)  → resolves the ability's `battle` expression
 *                            against a BattleAbilityContext (BattleSystem)
 *   castInField(id)        → resolves the ability's `field` expression
 *                            against FieldInteractableSystem + FieldServices
 *
 * Owns: catalog, learned set, ability points (EP), elemental summon charges,
 * the party (HP is delegated; statuses live here so they persist between
 * loops), and timed field effects (Cloak, Hover, Sand, Avoid, NPC sleep).
 *
 * See docs/ABILITY_SYSTEM.md.
 */
import * as THREE from 'three'
import type {
  AbilityContext, AbilityDefinition, AbilityEvent, AbilityResult, BattleEffect, Element, StatusId,
} from './AbilityTypes'
import { NEGATIVE_STATUSES } from './AbilityTypes'
import { ABILITY_DEFINITIONS, STARTER_ABILITIES, validateCatalog } from './AbilityCatalog'
import { CombatantStatus, STATUS_LABELS, elementMultiplier } from './StatusEffects'
import type { FieldInteractableSystem, Interactable } from './FieldInteractables'

// ─── Battle adapter ──────────────────────────────────────────────────────────

export interface BattleTarget {
  id: string
  name: string
  side: 'ally' | 'enemy'
  element: Element
  status: CombatantStatus
  getHP(): number
  getMaxHP(): number
  isDown(): boolean
}

/** Implemented by BattleSystem; the ability system never touches battle internals. */
export interface BattleAbilityContext {
  getSelectedEnemy(): BattleTarget | null
  getEnemies(): BattleTarget[]
  /** Apply final damage to an enemy (battle handles defeat/victory bookkeeping). */
  damageEnemy(target: BattleTarget, amount: number): void
  /** Party member chosen for an 'ally' ability (lowest HP % when absent). */
  getSelectedAlly?(): BattleTarget | null
}

// ─── Party ───────────────────────────────────────────────────────────────────

export interface PartyMember extends BattleTarget {
  setHP(value: number): void
  /** Allies carry their own EP pool; the Player (no getEP) uses the system pool. */
  getEP?(): number
  getMaxEP?(): number
  setEP?(value: number): void
}

// ─── Field services (implemented by main.ts) ─────────────────────────────────

export interface NearbyNPC {
  id: string
  position: THREE.Vector3
  hostile: boolean
  behaviour?: string
}

export interface PlayerAbilityModifiers {
  gravityScale: number
  maxFallSpeed: number
  speedScale: number
  /** Visual sink (Sand) in metres. */
  sinkOffset: number
  /** Visual opacity (Cloak). */
  opacity: number
}

export const DEFAULT_PLAYER_MODIFIERS: PlayerAbilityModifiers = {
  gravityScale: 1, maxFallSpeed: Infinity, speedScale: 1, sinkOffset: 0, opacity: 1,
}

export interface FieldServices {
  getPlayerPosition(): THREE.Vector3
  getPlayerFacing(): THREE.Vector3
  setPlayerPosition(p: THREE.Vector3): void
  isPlayerMoving(): boolean
  isSwimming(): boolean
  setPlayerModifiers(mods: PlayerAbilityModifiers): void
  /** Enemies ignore the player (Cloak / Sand). */
  setConcealed(concealed: boolean): void
  /** Hostile notice-range multiplier (Avoid). 1 = normal. */
  setEncounterRate(multiplier: number): void
  findNearestNPC(range: number): NearbyNPC | null
  sleepNPC(id: string, seconds: number): void
  getRetreatPoint(): THREE.Vector3 | null
  /** Open a list picker; callback receives the chosen id or null on cancel. */
  pickDestination(title: string, options: Array<{ id: string; label: string }>, cb: (id: string | null) => void): void
  /** Ground-level beach / sand check in addition to sand-patch interactables. */
  isOnSand(pos: THREE.Vector3): boolean
  notify(message: string): void
  /** Optional visual burst at a point. */
  burst?(pos: THREE.Vector3, element: Element): void
}

// ─── Config ──────────────────────────────────────────────────────────────────

export interface AbilityConfig {
  maxEp: number
  /** EP regained per second while walking in the field. */
  epRegenPerSecond: number
  /** Seconds between poison ticks while exploring. */
  fieldPoisonInterval: number
  /** Development default: every ability is known from the start. */
  learnAllOnStart: boolean
  /** Spend EP even when a field cast finds no target. */
  consumeOnMiss: boolean
  /** Range at which field hints ("Frost could freeze this") appear. */
  hintRange: number
  /** Chance an enemy hit inflicts poison/delude on the player. */
  enemyAfflictChance: number
  chargeMax: number
  /** Ability points enemies hold for Ability Drain. */
  enemyEp: number
}

const STORAGE_KEY = 'island-crisis.abilities.v1'

interface TimedEffect { id: string; remaining: number; onEnd: () => void }

// ─── System ──────────────────────────────────────────────────────────────────

export class AbilitySystem {
  readonly config: AbilityConfig = {
    maxEp: 30,
    epRegenPerSecond: 0.5,
    fieldPoisonInterval: 4,
    learnAllOnStart: true,
    consumeOnMiss: false,
    hintRange: 6,
    enemyAfflictChance: 0.12,
    chargeMax: 4,
    enemyEp: 12,
  }

  private defs = new Map<string, AbilityDefinition>()
  private learned = new Set<string>()
  private ep: number
  private charges: Record<Element, number> = { earth: 0, water: 0, fire: 0, wind: 0, neutral: 0 }
  private enemyEp = new Map<string, number>()
  private party: PartyMember[] = []
  private listeners: Array<(e: AbilityEvent) => void> = []
  private field: FieldInteractableSystem | null = null
  private services: FieldServices | null = null
  private timed = new Map<string, TimedEffect>()
  private modifiers: PlayerAbilityModifiers = { ...DEFAULT_PLAYER_MODIFIERS }
  private epAccumulator = 0
  private poisonTimer = 0
  private thoughts = new Map<string, string[]>()
  private lastFieldAbility: string | null = null
  /** Field leader (party body swap). null = the Player leads. */
  private fieldLeaderId: string | null = null
  /** The leading ally's field kit (replaces the learned list while they lead). */
  private fieldKit: Set<string> | null = null
  /** Verbs only an ally can perform in the field → that ally's display name. */
  private exclusiveFieldVerbs = new Map<string, string>()

  constructor(defs: AbilityDefinition[] = ABILITY_DEFINITIONS) {
    for (const d of defs) this.defs.set(d.id, d)
    const problems = validateCatalog(defs)
    if (problems.length) console.warn('⚠️ Ability catalog problems:\n - ' + problems.join('\n - '))
    this.ep = this.config.maxEp
    this.loadLearned()
  }

  // ── Wiring ────────────────────────────────────────────────────────────────

  setField(field: FieldInteractableSystem, services: FieldServices): void {
    this.field = field
    this.services = services
  }

  getField(): FieldInteractableSystem | null {
    return this.field
  }

  /** Verbs the Player can't use in the field (an ally's signature kit). */
  setFieldExclusives(verbToOwnerName: ReadonlyMap<string, string>): void {
    this.exclusiveFieldVerbs = new Map(verbToOwnerName)
  }

  /**
   * Who acts in the field. An ally leader casts from `kit` with their own EP;
   * null hands control back to the Player (learned list minus exclusives).
   */
  setFieldLeader(memberId: string | null, kit: string[] | null): void {
    this.fieldLeaderId = memberId
    this.fieldKit = memberId && kit ? new Set(kit) : null
    this.emit({ type: 'ep-changed', ep: this.getFieldEP(), maxEp: this.getFieldMaxEP() })
  }

  getFieldLeaderId(): string | null { return this.fieldLeaderId }

  private fieldCaster(): PartyMember | null {
    return this.fieldLeaderId ? this.getPartyMember(this.fieldLeaderId) : null
  }

  /** EP of whoever leads in the field. */
  getFieldEP(): number {
    const c = this.fieldCaster()
    return c ? this.getMemberEP(c) : this.getEP()
  }

  getFieldMaxEP(): number {
    const c = this.fieldCaster()
    return c?.getMaxEP ? c.getMaxEP() : this.getMaxEP()
  }

  /** Can the Player (or the leading ally) act on the world with `id`? Owner name when exclusive to another member. */
  fieldVerbOwner(id: string): string | null {
    return this.exclusiveFieldVerbs.get(id) ?? null
  }

  addPartyMember(member: PartyMember): void {
    this.party = this.party.filter(m => m.id !== member.id)
    this.party.push(member)
  }

  getParty(): PartyMember[] {
    return this.party
  }

  getLeader(): PartyMember | null {
    return this.party[0] ?? null
  }

  removePartyMember(id: string): void {
    this.party = this.party.filter(m => m.id !== id || m === this.party[0])
  }

  getPartyMember(id: string): PartyMember | null {
    return this.party.find(m => m.id === id) ?? null
  }

  /** EP of a member (allies have their own pool). */
  getMemberEP(member: PartyMember | null): number {
    return member?.getEP ? member.getEP() : this.getEP()
  }

  private setMemberEP(member: PartyMember, value: number): void {
    if (member.setEP) member.setEP(value)
    else this.setEP(value)
  }

  onEvent(cb: (e: AbilityEvent) => void): () => void {
    this.listeners.push(cb)
    return () => { this.listeners = this.listeners.filter(l => l !== cb) }
  }

  private emit(e: AbilityEvent): void {
    for (const l of this.listeners) {
      try { l(e) } catch (err) { console.warn('Ability listener error', err) }
    }
  }

  // ── Catalog / learning ────────────────────────────────────────────────────

  getDefinition(id: string): AbilityDefinition | undefined {
    return this.defs.get(id)
  }

  getAllDefinitions(): AbilityDefinition[] {
    return [...this.defs.values()]
  }

  /** Register or override a definition at runtime (mods, editor). */
  registerDefinition(def: AbilityDefinition): void {
    this.defs.set(def.id, def)
  }

  /** Rename an ability's display name without touching its verb. */
  rename(id: string, name: string): void {
    const d = this.defs.get(id)
    if (d) d.name = name
  }

  isLearned(id: string): boolean {
    return this.learned.has(id)
  }

  learn(id: string): boolean {
    if (!this.defs.has(id) || this.learned.has(id)) return false
    this.learned.add(id)
    this.saveLearned()
    this.emit({ type: 'learned', abilityId: id })
    return true
  }

  forget(id: string): void {
    this.learned.delete(id)
    this.saveLearned()
  }

  learnAll(): void {
    for (const id of this.defs.keys()) this.learned.add(id)
    this.saveLearned()
  }

  /** Save-slot snapshot (SaveSystem participant). */
  exportState(): { learned: string[]; ep: number; charges: Record<Element, number> } {
    return { learned: [...this.learned], ep: this.ep, charges: { ...this.charges } }
  }

  importState(state: { learned?: string[]; ep?: number; charges?: Partial<Record<Element, number>> } | null | undefined): void {
    if (!this.config.learnAllOnStart && Array.isArray(state?.learned)) {
      this.learned = new Set(state!.learned!.filter(id => this.defs.has(id)))
      if (!this.learned.size) this.learned = new Set(STARTER_ABILITIES.filter(id => this.defs.has(id)))
      this.saveLearned()
    }
    for (const el of Object.keys(this.charges) as Element[]) this.charges[el] = Math.max(0, state?.charges?.[el] ?? 0)
    this.setEP(typeof state?.ep === 'number' ? state.ep : this.config.maxEp)
  }

  /** Fresh journey: starter kit (or everything when learnAllOnStart), full EP, no charges. */
  resetState(): void {
    if (this.config.learnAllOnStart) for (const id of this.defs.keys()) this.learned.add(id)
    else this.resetLearned()
    for (const el of Object.keys(this.charges) as Element[]) this.charges[el] = 0
    this.setEP(this.config.maxEp)
  }

  resetLearned(): void {
    this.learned = new Set(STARTER_ABILITIES.filter(id => this.defs.has(id)))
    this.saveLearned()
  }

  private loadLearned(): void {
    if (this.config.learnAllOnStart) {
      for (const id of this.defs.keys()) this.learned.add(id)
      return
    }
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      const parsed: unknown = raw ? JSON.parse(raw) : null
      if (Array.isArray(parsed)) {
        for (const id of parsed) if (typeof id === 'string' && this.defs.has(id)) this.learned.add(id)
      }
    } catch { /* corrupt storage → starter kit */ }
    if (this.learned.size === 0) this.resetLearned()
  }

  private saveLearned(): void {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify([...this.learned])) } catch { /* non-fatal */ }
  }

  /** Learned abilities with an expression for this context. */
  getAvailable(context: AbilityContext): AbilityDefinition[] {
    if (context === 'field') {
      if (this.fieldKit) return [...this.fieldKit].map(id => this.defs.get(id)).filter((d): d is AbilityDefinition => !!d?.field)
      return this.getAllDefinitions().filter(d => this.learned.has(d.id) && !!d.field && !this.exclusiveFieldVerbs.has(d.id))
    }
    return this.getAllDefinitions().filter(d => this.learned.has(d.id) && !!d.battle)
  }

  /** Learned abilities that exist but cannot be used in this context (shown greyed). */
  getUnavailable(context: AbilityContext): AbilityDefinition[] {
    return this.getAllDefinitions().filter(d => this.learned.has(d.id) && (context === 'battle' ? !d.battle : !d.field))
  }

  /** Summary line for the expression that applies in `context`. */
  describeFor(def: AbilityDefinition, context: AbilityContext): string {
    const expr = context === 'battle' ? def.battle : def.field
    if (expr) return expr.summary
    return context === 'battle' ? 'No effect in battle.' : 'Battle only.'
  }

  // ── Resources ─────────────────────────────────────────────────────────────

  getEP(): number { return Math.floor(this.ep) }
  getMaxEP(): number { return this.config.maxEp }

  setEP(value: number): void {
    this.ep = Math.max(0, Math.min(this.config.maxEp, value))
    this.emit({ type: 'ep-changed', ep: this.getEP(), maxEp: this.config.maxEp })
  }

  restoreEP(amount: number): void {
    this.setEP(this.ep + amount)
  }

  getCharges(): Readonly<Record<Element, number>> {
    return this.charges
  }

  setCharge(element: Element, value: number): void {
    this.charges[element] = Math.max(0, Math.min(this.config.chargeMax, value))
  }

  /**
   * Why an ability can't be used right now, or null if it can.
   * `casterId` picks the party member (allies use their own EP and their own
   * signature list, so the learned check applies to the Player only).
   */
  checkUsable(id: string, context: AbilityContext, casterId?: string): string | null {
    const def = this.defs.get(id)
    if (!def) return 'Unknown ability.'
    if (context === 'field' && !casterId && this.fieldLeaderId) casterId = this.fieldLeaderId
    const leader = this.getLeader()
    const caster = (casterId ? this.getPartyMember(casterId) : null) ?? leader
    const isLeader = !caster || caster === leader
    if (context === 'field') {
      if (!isLeader && this.fieldKit && casterId === this.fieldLeaderId && !this.fieldKit.has(id)) return `${caster?.name ?? 'They'} can't do that.`
      const owner = this.exclusiveFieldVerbs.get(id)
      if (isLeader && owner) return `Only ${owner} can do that.`
    }
    if (isLeader && !this.learned.has(id)) return 'Not learned.'
    const expr = context === 'battle' ? def.battle : def.field
    if (!expr) return context === 'battle' ? 'No effect in battle.' : 'Battle only.'
    if (this.getMemberEP(caster) < def.cost) return 'Not enough EP.'
    if (context === 'battle' && caster?.status.has('bind')) return 'Bound — abilities are sealed.'
    if (def.battle?.charges && context === 'battle' && this.charges[def.element] < def.battle.charges) {
      return `Needs ${def.battle.charges} ${def.element} charges (${this.charges[def.element]}).`
    }
    return null
  }

  private spend(def: AbilityDefinition, caster?: PartyMember | null): number {
    if (caster) this.setMemberEP(caster, this.getMemberEP(caster) - def.cost)
    else this.setEP(this.ep - def.cost)
    return def.cost
  }

  /** Item effects that touch ability resources/statuses (Ether, Antidote…). */
  applyItemEffects(effects: Array<{ stat: string; value: number }>): void {
    for (const fx of effects) {
      if (fx.stat === 'mp' || fx.stat === 'ep') this.restoreEP(fx.value)
      else if (fx.stat.startsWith('cure:')) {
        const which = fx.stat.slice(5)
        const ids: StatusId[] | 'all-negative' = which === 'all' ? 'all-negative' : [which as StatusId]
        for (const m of this.party) m.status.cure(ids)
        this.emit({ type: 'status-changed', memberId: 'party' })
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // BATTLE LOOP
  // ══════════════════════════════════════════════════════════════════════════

  castInBattle(id: string, ctx: BattleAbilityContext, casterId?: string): AbilityResult {
    const blocked = this.checkUsable(id, 'battle', casterId)
    const def = this.defs.get(id)
    if (blocked || !def?.battle) return this.finish(id, 'battle', { ok: false, messages: [blocked ?? 'Cannot use that.'], spent: 0 })

    const caster = (casterId ? this.getPartyMember(casterId) : null) ?? this.getLeader()
    if (!caster) return this.finish(id, 'battle', { ok: false, messages: ['No caster.'], spent: 0 })

    const targets = this.resolveBattleTargets(def.battle.target, ctx, caster)
    if (targets.length === 0) {
      const msg = def.battle.target === 'fallen-ally' ? 'No one has fallen.' : 'No valid target.'
      return this.finish(id, 'battle', { ok: false, messages: [msg], spent: 0 })
    }

    const spent = this.spend(def, caster)
    if (def.battle.charges) this.charges[def.element] -= def.battle.charges
    const messages: string[] = [`${caster.name} uses ${def.icon} ${def.name}!`]
    let damageDealt = 0

    for (const effect of def.battle.effects) {
      for (const target of targets) {
        const r = this.applyBattleEffect(effect, caster, target, ctx, damageDealt)
        damageDealt += r.damage
        if (r.message) messages.push(r.message)
      }
    }

    const dealsElementalDamage = def.battle.effects.some(e => e.kind === 'damage') && def.element !== 'neutral'
    if (dealsElementalDamage && !def.battle.charges) {
      this.setCharge(def.element, this.charges[def.element] + 1)
    }

    return this.finish(id, 'battle', { ok: true, messages, spent })
  }

  private resolveBattleTargets(mode: string, ctx: BattleAbilityContext, caster: PartyMember): BattleTarget[] {
    const alive = this.party.filter(m => !m.isDown())
    switch (mode) {
      case 'enemy': {
        const t = ctx.getSelectedEnemy()
        return t && !t.isDown() ? [t] : []
      }
      case 'all-enemies': return ctx.getEnemies().filter(e => !e.isDown())
      case 'self': return caster.isDown() ? [] : [caster]
      case 'ally': {
        const chosen = ctx.getSelectedAlly?.()
        if (chosen && !chosen.isDown()) return [chosen]
        const sorted = [...alive].sort((a, b) => a.getHP() / a.getMaxHP() - b.getHP() / b.getMaxHP())
        return sorted.slice(0, 1)
      }
      case 'all-allies': return alive
      case 'fallen-ally': {
        const chosen = ctx.getSelectedAlly?.()
        if (chosen && chosen.isDown()) return [chosen]
        return this.party.filter(m => m.isDown()).slice(0, 1)
      }
      default: return []
    }
  }

  /** Damage formula shared by abilities and (via computeDamage) basic attacks. */
  computeDamage(power: number, element: Element, physical: boolean, attacker: CombatantStatus | null, defender: BattleTarget): number {
    const variance = 0.85 + Math.random() * 0.3
    let dmg = power * variance
    // Attack stages fully scale physical abilities and partially scale elemental ones.
    if (attacker) dmg *= attacker.stageMultiplier('attack') ** (physical ? 1 : 0.5)
    dmg /= defender.status.stageMultiplier(physical ? 'defense' : 'resist')
    dmg *= elementMultiplier(element, defender.element)
    return Math.max(1, Math.round(dmg))
  }

  private applyBattleEffect(
    effect: BattleEffect, caster: PartyMember, target: BattleTarget, ctx: BattleAbilityContext, damageSoFar: number,
  ): { damage: number; message?: string } {
    switch (effect.kind) {
      case 'damage': {
        const amount = this.computeDamage(effect.power, effect.element, !!effect.physical, caster.status, target)
        const mult = elementMultiplier(effect.element, target.element)
        if (target.side === 'enemy') ctx.damageEnemy(target, amount)
        else (target as PartyMember).setHP(target.getHP() - amount)
        const tag = mult > 1 ? ' Super effective!' : mult < 1 ? ' Resisted.' : ''
        if (target.status.has('sleep') && Math.random() < 0.5) target.status.remove('sleep')
        return { damage: amount, message: `${target.name} takes ${amount} damage.${tag}` }
      }
      case 'heal': {
        if (target.side !== 'ally') return { damage: 0 }
        const m = target as PartyMember
        const amount = effect.amount ?? Math.round(m.getMaxHP() * (effect.percent ?? 0) / 100)
        const before = m.getHP()
        m.setHP(Math.min(m.getMaxHP(), before + amount))
        return { damage: 0, message: `${m.name} recovers ${m.getHP() - before} HP.` }
      }
      case 'revive': {
        const m = target as PartyMember
        if (!m.isDown()) return { damage: 0 }
        m.setHP(Math.max(1, Math.round(m.getMaxHP() * effect.percent / 100)))
        m.status.clear()
        return { damage: 0, message: `${m.name} is revived!` }
      }
      case 'stage': {
        const v = target.status.addStage(effect.stat, effect.stages, effect.turns)
        const verb = effect.stages > 0 ? 'rises' : 'falls'
        return { damage: 0, message: `${target.name}'s ${effect.stat} ${verb} (${v > 0 ? '+' : ''}${v}).` }
      }
      case 'status': {
        if (Math.random() > effect.chance) return { damage: 0, message: `${target.name} resists ${STATUS_LABELS[effect.status].label.toLowerCase()}.` }
        const applied = target.status.apply(effect.status, effect.turns)
        if (!applied) return { damage: 0, message: `${target.name}'s ward absorbs it.` }
        return { damage: 0, message: `${target.name} is ${STATUS_LABELS[effect.status].adjective}! ${STATUS_LABELS[effect.status].icon}` }
      }
      case 'cure': {
        const removed = target.status.cure(effect.statuses)
        this.emit({ type: 'status-changed', memberId: target.id })
        return { damage: 0, message: removed.length ? `${target.name} is cured of ${removed.join(', ')}.` : `${target.name} has nothing to cure.` }
      }
      case 'drain': {
        const heal = Math.round(damageSoFar * effect.ratio)
        caster.setHP(Math.min(caster.getMaxHP(), caster.getHP() + heal))
        return { damage: 0, message: heal ? `${caster.name} absorbs ${heal} HP.` : undefined }
      }
      case 'drain-ep': {
        const pool = this.enemyEp.get(target.id) ?? this.config.enemyEp
        const stolen = Math.min(pool, effect.amount)
        this.enemyEp.set(target.id, pool - stolen)
        this.setMemberEP(caster, this.getMemberEP(caster) + stolen)
        return { damage: 0, message: stolen ? `${caster.name} absorbs ${stolen} EP.` : `${target.name} has no EP left.` }
      }
    }
  }

  /**
   * Enemy pre-action status check. Returns how the enemy's turn resolves:
   *   'skip'     — asleep / stunned / bound (no attack)
   *   'self-hit' — confused and hits itself
   *   'miss'     — deluded and misses
   *   'act'      — attacks normally
   */
  resolveEnemyIntent(enemy: BattleTarget): { intent: 'skip' | 'self-hit' | 'miss' | 'act'; message?: string } {
    const s = enemy.status
    if (s.has('sleep')) {
      if (Math.random() < 0.25) { s.remove('sleep'); return { intent: 'act', message: `${enemy.name} wakes up!` } }
      return { intent: 'skip', message: `${enemy.name} is fast asleep. 💤` }
    }
    if (s.has('stun')) return { intent: 'skip', message: `${enemy.name} is stunned and can't move. 💫` }
    if (s.has('bind') && Math.random() < 0.5) return { intent: 'skip', message: `${enemy.name} strains against its bonds. ⛓` }
    if (s.has('confuse') && Math.random() < 0.4) return { intent: 'self-hit', message: `${enemy.name} is confused and hurts itself! 😵` }
    const missChance = 0.05 + (s.has('delude') ? 0.45 : 0) + (1 - 1 / s.stageMultiplier('accuracy')) * 0.5
    if (Math.random() < missChance) return { intent: 'miss', message: `${enemy.name}'s attack misses!` }
    return { intent: 'act' }
  }

  /** Scales an enemy's raw hit against a party member (stages, Shielded). Consumes Shielded. */
  scaleIncomingDamage(raw: number, attacker: BattleTarget, defender: BattleTarget): number {
    let dmg = raw * attacker.status.stageMultiplier('attack') / defender.status.stageMultiplier('defense')
    if (defender.status.has('shielded')) {
      dmg *= 0.5
      defender.status.remove('shielded')
    }
    return Math.max(1, Math.round(dmg))
  }

  /** Scales the player's basic attack by stages + elements. */
  scaleOutgoingDamage(raw: number, attacker: BattleTarget, defender: BattleTarget): number {
    return Math.max(1, Math.round(raw * attacker.status.stageMultiplier('attack') / defender.status.stageMultiplier('defense')))
  }

  /** Random affliction from an enemy hit. Returns a message when applied. */
  rollEnemyAffliction(target: BattleTarget): string | null {
    if (Math.random() >= this.config.enemyAfflictChance) return null
    const s: StatusId = Math.random() < 0.7 ? 'poison' : 'delude'
    if (!target.status.apply(s, s === 'poison' ? Infinity : 3)) return `${target.name}'s ward absorbs the affliction.`
    this.emit({ type: 'status-changed', memberId: target.id })
    return `${target.name} is ${STATUS_LABELS[s].adjective}! ${STATUS_LABELS[s].icon}`
  }

  /**
   * End-of-round: poison ticks on everyone, durations decrement.
   * `damageEnemy` lets battle route enemy poison through its defeat logic.
   */
  endRound(enemies: BattleTarget[], damageEnemy: (t: BattleTarget, amt: number) => void): string[] {
    const msgs: string[] = []
    for (const m of this.party) {
      if (m.isDown()) continue
      if (m.status.has('poison')) {
        const dmg = Math.max(1, Math.round(m.getMaxHP() * 0.06))
        m.setHP(Math.max(1, m.getHP() - dmg))
        msgs.push(`${m.name} suffers ${dmg} poison damage.`)
      }
      const expired = m.status.tickTurn()
      if (expired.length) msgs.push(`${m.name}: ${expired.map(e => STATUS_LABELS[e].label).join(', ')} wore off.`)
    }
    for (const e of enemies) {
      if (e.isDown()) continue
      if (e.status.has('poison')) {
        const dmg = Math.max(1, Math.round(e.getMaxHP() * 0.1))
        damageEnemy(e, dmg)
        msgs.push(`${e.name} takes ${dmg} poison damage.`)
      }
      e.status.tickTurn()
    }
    return msgs
  }

  /** Called when a battle ends: battle-scoped effects drop, poison persists into the field. */
  onBattleEnd(): void {
    for (const m of this.party) m.status.clearBattleScoped()
    this.enemyEp.clear()
    this.emit({ type: 'status-changed', memberId: 'party' })
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FIELD LOOP
  // ══════════════════════════════════════════════════════════════════════════

  getLastFieldAbility(): string | null {
    return this.lastFieldAbility
  }

  /**
   * Field target mode: what `id` can act on around the caster, best first.
   * Empty for verbs that do not aim at interactables (self / area / npc).
   */
  fieldCandidates(id: string): Interactable[] {
    const def = this.defs.get(id)
    if (!def?.field || def.field.target !== 'interactable' || !this.services || !this.field) return []
    if ((def.field.handler ?? def.id) === 'carry' && this.field.getCarried()) return []
    return this.field.findCandidates(def.id, this.services.getPlayerPosition(), this.services.getPlayerFacing(), def.field.range)
  }

  /** How many targets one cast of `id` may take (EP is paid per target; at most 3). */
  fieldMaxTargets(id: string): number {
    const def = this.defs.get(id)
    if (!def) return 1
    if (def.cost <= 0) return 3
    return Math.max(1, Math.min(3, Math.floor(this.getFieldEP() / def.cost)))
  }

  castInField(id: string, targets?: Interactable[]): AbilityResult {
    const def = this.defs.get(id)
    const blocked = this.checkUsable(id, 'field')
    if (blocked || !def?.field) return this.finish(id, 'field', { ok: false, messages: [blocked ?? 'Cannot use that here.'], spent: 0 })
    if (!this.services || !this.field) return this.finish(id, 'field', { ok: false, messages: ['Field abilities are not ready.'], spent: 0 })
    if (this.services.isSwimming() && !['cure', 'ply', 'wish', 'cure-poison', 'restore', 'revive', 'reveal', 'retreat'].includes(id)) {
      return this.finish(id, 'field', { ok: false, messages: ["You can't do that while swimming."], spent: 0 })
    }

    this.lastFieldAbility = id
    const handler = def.field.handler ?? def.id
    const result = this.runFieldExpression(def, handler, targets)
    return this.finish(id, 'field', result)
  }

  /**
   * Where a field cast of `id` would land, without casting it — used by the cast
   * presenter to aim the animation / VFX. Returns null when the cast would fail
   * outright (blocked, no target), so the caller can resolve it immediately.
   * `self: true` means the effect lands on the caster.
   */
  previewFieldTarget(id: string, targets?: Interactable[]): { self: boolean; area: boolean; points: THREE.Vector3[]; /** Height of the points above the ground. */ height: number } | null {
    const def = this.defs.get(id)
    if (!def?.field || !this.services || !this.field) return null
    if (this.checkUsable(id, 'field')) return null
    if (targets?.length) {
      return { self: false, area: targets.length > 1, points: targets.map(t => t.root.position.clone().add(new THREE.Vector3(0, 0.8, 0))), height: 0.8 }
    }
    const svc = this.services
    const pos = svc.getPlayerPosition()
    const expr = def.field
    if (svc.isSwimming() && !['cure', 'ply', 'wish', 'cure-poison', 'restore', 'revive', 'reveal', 'retreat'].includes(id)) return null
    switch (expr.target) {
      case 'interactable': {
        if ((def.field.handler ?? def.id) === 'carry' && this.field.getCarried()) return { self: true, area: false, points: [], height: 0 }
        const t = this.field.findTarget(def.id, pos, svc.getPlayerFacing(), expr.range)
        return t ? { self: false, area: false, points: [t.root.position.clone().add(new THREE.Vector3(0, 0.8, 0))], height: 0.8 } : null
      }
      case 'area': {
        const ts = this.field.findInRadius(def.id, pos, expr.range)
        return ts.length ? { self: false, area: true, points: ts.map(t => t.root.position.clone().add(new THREE.Vector3(0, 1.0, 0))), height: 1.0 } : null
      }
      case 'npc': {
        const npc = svc.findNearestNPC(expr.range)
        return npc ? { self: false, area: false, points: [npc.position.clone().add(new THREE.Vector3(0, 1.2, 0))], height: 1.2 } : null
      }
      case 'self':
        return { self: true, area: false, points: [], height: 0 }
    }
  }

  private runFieldExpression(def: AbilityDefinition, handler: string, targets?: Interactable[]): AbilityResult {
    const svc = this.services!
    const field = this.field!
    const expr = def.field!
    const pos = svc.getPlayerPosition()
    const facing = svc.getPlayerFacing()

    const success = (message: string, at?: THREE.Vector3): AbilityResult => {
      if (at) svc.burst?.(at, def.element)
      return { ok: true, messages: [message], spent: this.spend(def, this.fieldCaster()) }
    }
    const miss = (message: string): AbilityResult =>
      ({ ok: false, messages: [message], spent: this.config.consumeOnMiss ? this.spend(def, this.fieldCaster()) : 0 })

    // Carry: put down is free and needs no target.
    if (handler === 'carry' && field.getCarried()) {
      const r = field.putDown()
      return { ok: r.ok, messages: [r.message], spent: 0 }
    }

    // Field target mode: the player picked the targets; EP is paid per target hit.
    if (targets?.length && expr.target === 'interactable') {
      const caster = this.fieldCaster()
      const msgs: string[] = []
      let spent = 0
      for (const t of targets) {
        if (spent > 0 && this.getFieldEP() < def.cost) break // out of EP after the first
        const r = field.react(t, def.id)
        if (!r.ok) continue
        svc.burst?.(t.root.position.clone().add(new THREE.Vector3(0, 0.8, 0)), def.element)
        spent += this.spend(def, caster)
        msgs.push(r.message)
      }
      if (!msgs.length) return miss(`Nothing there reacts to ${def.name}.`)
      return { ok: true, messages: [...new Set(msgs)], spent }
    }

    switch (expr.target) {
      case 'interactable': {
        const target = field.findTarget(def.id, pos, facing, expr.range)
        if (!target) return miss(`Nothing nearby reacts to ${def.name}.`)
        const at = target.root.position.clone().add(new THREE.Vector3(0, 0.8, 0))
        const r = field.react(target, def.id)
        return r.ok ? success(r.message, at) : miss(r.message)
      }
      case 'area': {
        const targets = field.findInRadius(def.id, pos, expr.range)
        if (!targets.length) return miss(`${def.name} ripples outward, but nothing stirs.`)
        const msgs = targets.map(t => field.react(t, def.id)).filter(r => r.ok).map(r => r.message)
        if (!msgs.length) return miss('Nothing stirs.')
        return { ok: true, messages: msgs, spent: this.spend(def, this.fieldCaster()) }
      }
      case 'npc':
        return this.runNpcExpression(def, expr.range, expr.duration ?? 20, success, miss)
      case 'self':
        return this.runSelfExpression(def, handler, success, miss)
    }
  }

  private runNpcExpression(
    def: AbilityDefinition, range: number, duration: number,
    success: (m: string, at?: THREE.Vector3) => AbilityResult, miss: (m: string) => AbilityResult,
  ): AbilityResult {
    const svc = this.services!
    const npc = svc.findNearestNPC(range)
    if (!npc) return miss('No one is close enough.')
    const at = npc.position.clone().add(new THREE.Vector3(0, 1.8, 0))
    if (def.id === 'mind-read') return success(`💭 ${npc.id}: “${this.thoughtFor(npc)}”`, at)
    if (def.id === 'sleep') {
      svc.sleepNPC(npc.id, duration)
      return success(`${npc.id} drifts off to sleep. 💤`, at)
    }
    return miss('Nothing happens.')
  }

  private runSelfExpression(
    def: AbilityDefinition, handler: string,
    success: (m: string, at?: THREE.Vector3) => AbilityResult, miss: (m: string) => AbilityResult,
  ): AbilityResult {
    const svc = this.services!
    const field = this.field!
    const pos = svc.getPlayerPosition()
    const duration = def.field!.duration ?? 10

    switch (handler) {
      case 'party-heal': {
        const effects = def.battle?.effects.filter(e => e.kind === 'heal') ?? []
        const alive = this.party.filter(m => !m.isDown())
        const targets: PartyMember[] = def.battle?.target === 'all-allies'
          ? alive
          : alive.sort((a, b) => a.getHP() / a.getMaxHP() - b.getHP() / b.getMaxHP()).slice(0, 1)
        if (!targets.length || targets.every(m => m.getHP() >= m.getMaxHP())) return miss('Everyone is already at full health.')
        const msgs: string[] = []
        for (const e of effects) for (const t of targets) {
          const before = t.getHP()
          const amount = e.kind === 'heal' ? (e.amount ?? Math.round(t.getMaxHP() * (e.percent ?? 0) / 100)) : 0
          t.setHP(Math.min(t.getMaxHP(), before + amount))
          msgs.push(`${t.name} recovers ${t.getHP() - before} HP.`)
        }
        return success(msgs.join(' '), pos)
      }
      case 'party-cure': {
        const cure = def.battle?.effects.find(e => e.kind === 'cure')
        if (!cure || cure.kind !== 'cure') return miss('Nothing happens.')
        const removed = this.party.flatMap(m => m.status.cure(cure.statuses))
        if (!removed.length) return miss('No one needs curing.')
        this.emit({ type: 'status-changed', memberId: 'party' })
        return success(`Cured: ${[...new Set(removed)].join(', ')}.`, pos)
      }
      case 'party-revive': {
        const fallen = this.party.find(m => m.isDown())
        if (!fallen) return miss('No one has fallen.')
        fallen.setHP(Math.round(fallen.getMaxHP() * 0.5))
        fallen.status.clear()
        return success(`${fallen.name} is revived!`, pos)
      }
      case 'reveal': {
        const n = field.reveal(pos, def.field!.range, duration)
        return n ? success(`Reveal uncovers ${n} hidden thing${n > 1 ? 's' : ''}.`, pos) : miss('Nothing hidden here.')
      }
      case 'hover':
        this.startTimed('hover', duration, { gravityScale: 0.12, maxFallSpeed: 0.6 }, 'You settle back down.')
        return success(`You float lightly for ${duration}s.`, pos)
      case 'cloak':
        svc.setConcealed(true)
        this.startTimed('cloak', duration, { opacity: 0.35 }, 'The shadows release you.', () => this.refreshConcealment())
        return success(`You melt into the shadows for ${duration}s.`, pos)
      case 'avoid':
        svc.setEncounterRate(0.3)
        this.startTimed('avoid', duration, {}, 'Your presence is noticeable again.', () => svc.setEncounterRate(1))
        return success(`Hostiles will notice you far less for ${duration}s.`, pos)
      case 'sand': {
        if (this.timed.has('sand')) {
          this.endTimed('sand')
          return { ok: true, messages: ['You rise out of the sand.'], spent: 0 }
        }
        if (!field.isInSandArea(pos) && !svc.isOnSand(pos)) return miss('The ground here is too firm.')
        svc.setConcealed(true)
        field.setSandGatesOpen(true)
        this.startTimed('sand', duration, { sinkOffset: 1.35, speedScale: 1.4 }, 'You rise out of the sand.', () => {
          field.setSandGatesOpen(false)
          this.refreshConcealment()
        })
        return success('You sink beneath the sand.', pos)
      }
      case 'retreat': {
        const p = svc.getRetreatPoint()
        if (!p) return miss('There is nowhere to retreat to.')
        svc.setPlayerPosition(p)
        return success('You are whisked back to the entrance.', p)
      }
      case 'teleport': {
        const pads = field.getTeleportPads().filter(p => p.state === 'attuned' && p.root.position.distanceTo(pos) > 4)
        if (!pads.length) return miss('You have not attuned to any other teleport point.')
        const spent = this.spend(def)
        svc.pickDestination('Teleport to…', pads.map(p => ({ id: p.id, label: p.data.label ?? p.id })), chosen => {
          const pad = chosen ? field.get(chosen) : undefined
          if (!pad) { this.restoreEP(spent); svc.notify('Teleport cancelled.'); return }
          const dest = pad.root.position.clone().add(new THREE.Vector3(0, 1, 0))
          svc.setPlayerPosition(dest)
          svc.burst?.(dest, def.element)
          svc.notify(`You arrive at ${pad.data.label ?? pad.id}.`)
        })
        return { ok: true, messages: ['Choose a destination.'], spent }
      }
      default:
        return miss('Nothing happens.')
    }
  }

  // ── Timed field effects ───────────────────────────────────────────────────

  private timedMods = new Map<string, Partial<PlayerAbilityModifiers>>()

  private startTimed(id: string, seconds: number, mods: Partial<PlayerAbilityModifiers>, endMessage: string, onEnd?: () => void): void {
    this.timed.get(id)?.onEnd()
    this.timedMods.set(id, mods)
    this.timed.set(id, {
      id, remaining: seconds,
      onEnd: () => {
        this.timedMods.delete(id)
        this.timed.delete(id)
        this.recomputeModifiers()
        onEnd?.()
        this.services?.notify(endMessage)
      },
    })
    this.recomputeModifiers()
  }

  private endTimed(id: string): void {
    this.timed.get(id)?.onEnd()
  }

  /** End every timed field effect (e.g. when a battle starts). */
  endAllTimed(except: string[] = []): void {
    for (const id of [...this.timed.keys()]) if (!except.includes(id)) this.endTimed(id)
  }

  isEffectActive(id: string): boolean {
    return this.timed.has(id)
  }

  getActiveEffects(): Array<{ id: string; remaining: number }> {
    return [...this.timed.values()].map(t => ({ id: t.id, remaining: t.remaining }))
  }

  private refreshConcealment(): void {
    this.services?.setConcealed(this.timed.has('cloak') || this.timed.has('sand'))
  }

  private recomputeModifiers(): void {
    const m: PlayerAbilityModifiers = { ...DEFAULT_PLAYER_MODIFIERS }
    for (const mods of this.timedMods.values()) {
      if (mods.gravityScale !== undefined) m.gravityScale = Math.min(m.gravityScale, mods.gravityScale)
      if (mods.maxFallSpeed !== undefined) m.maxFallSpeed = Math.min(m.maxFallSpeed, mods.maxFallSpeed)
      if (mods.speedScale !== undefined) m.speedScale *= mods.speedScale
      if (mods.sinkOffset !== undefined) m.sinkOffset = Math.max(m.sinkOffset, mods.sinkOffset)
      if (mods.opacity !== undefined) m.opacity = Math.min(m.opacity, mods.opacity)
    }
    this.modifiers = m
    this.services?.setPlayerModifiers(m)
  }

  getModifiers(): Readonly<PlayerAbilityModifiers> {
    return this.modifiers
  }

  // ── Mind Read ─────────────────────────────────────────────────────────────

  /** Authored thoughts for an NPC (Mind Read cycles through them). */
  registerThoughts(npcId: string, lines: string[]): void {
    this.thoughts.set(npcId, lines)
  }

  private thoughtCursor = new Map<string, number>()

  private thoughtFor(npc: NearbyNPC): string {
    const authored = this.thoughts.get(npc.id)
    if (authored?.length) {
      const i = this.thoughtCursor.get(npc.id) ?? 0
      this.thoughtCursor.set(npc.id, (i + 1) % authored.length)
      return authored[i]
    }
    if (npc.hostile) {
      return npc.behaviour === 'follow'
        ? 'Almost within reach… just a little closer.'
        : 'This is my ground. Anyone who wanders in pays for it.'
    }
    const generic = [
      'I wonder what lies beyond the old stone walls…',
      'They say something is buried where the leaves pile up.',
      'If only someone could freeze that water, we could cross.',
      'I heard a strange hum near the ring of light.',
    ]
    let h = 0
    for (const c of npc.id) h = (h * 31 + c.charCodeAt(0)) | 0
    return generic[Math.abs(h) % generic.length]
  }

  // ── Hints ─────────────────────────────────────────────────────────────────

  /**
   * "Can I freeze this?" — returns the nearest interactable within hintRange
   * that a *learned* verb can act on, with the verbs that apply.
   */
  getFieldHint(): { target: Interactable; verbs: AbilityDefinition[] } | null {
    if (!this.services || !this.field) return null
    const pos = this.services.getPlayerPosition()
    let best: { target: Interactable; verbs: AbilityDefinition[] } | null = null
    let bestD = this.config.hintRange
    const verbs = this.getAvailable('field').filter(d => d.field!.target === 'interactable' || d.field!.target === 'area')
    for (const inst of this.field.all()) {
      const d = inst.root.position.distanceTo(pos)
      if (d > bestD) continue
      const applicable = verbs.filter(v => this.field!.reacts(inst, v.id))
      if (!applicable.length) continue
      bestD = d
      best = { target: inst, verbs: applicable }
    }
    return best
  }

  // ── Per-frame (field) ─────────────────────────────────────────────────────

  /** Call each frame while exploring (not in battle/menus). */
  updateField(dt: number): void {
    if (dt <= 0) return
    for (const t of [...this.timed.values()]) {
      t.remaining -= dt
      if (t.remaining <= 0) t.onEnd()
    }

    const moving = this.services?.isPlayerMoving() ?? false
    if (moving && this.ep < this.config.maxEp) {
      this.epAccumulator += dt * this.config.epRegenPerSecond
      if (this.epAccumulator >= 1) {
        const whole = Math.floor(this.epAccumulator)
        this.epAccumulator -= whole
        this.restoreEP(whole)
      }
    }

    // Field poison: chips HP while walking, never below 1.
    if (moving && this.party.some(m => m.status.has('poison'))) {
      this.poisonTimer += dt
      if (this.poisonTimer >= this.config.fieldPoisonInterval) {
        this.poisonTimer = 0
        for (const m of this.party) {
          if (m.status.has('poison') && m.getHP() > 1) m.setHP(m.getHP() - 1)
        }
      }
    }
  }

  // ── Results ───────────────────────────────────────────────────────────────

  private finish(id: string, context: AbilityContext, result: AbilityResult): AbilityResult {
    this.emit({ type: 'cast', abilityId: id, context, result })
    return result
  }

  /** Debug: dumps config + state. */
  printState(): void {
    console.log('🔮 Ability system', {
      config: { ...this.config },
      ep: `${this.getEP()}/${this.config.maxEp}`,
      charges: { ...this.charges },
      learned: [...this.learned],
      party: this.party.map(m => ({ id: m.id, hp: `${m.getHP()}/${m.getMaxHP()}`, status: m.status.describe() })),
      activeEffects: this.getActiveEffects(),
    })
  }
}

export { NEGATIVE_STATUSES }
