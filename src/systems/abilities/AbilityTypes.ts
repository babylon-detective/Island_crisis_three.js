/**
 * Ability system — shared type vocabulary.
 *
 * An ability is ONE verb (stable `id`) that may have up to two *expressions*:
 *   - `battle` — how the verb resolves inside the battle loop
 *   - `field`  — how the verb resolves inside the exploration loop
 *
 * The verb never changes; the context chooses the expression. Display names
 * are deliberately separate from ids so they can be renamed freely.
 * See docs/ABILITY_SYSTEM.md.
 */

// ─── Classification ──────────────────────────────────────────────────────────

/** Top layer of the hierarchy. */
export type AbilityLoop = 'combat' | 'field' | 'shared'

/** Execution context an ability is being used in. */
export type AbilityContext = 'battle' | 'field'

export type Element = 'earth' | 'water' | 'fire' | 'wind' | 'neutral'

/**
 * The six interaction families ("verbs" the player learns) plus the
 * battle-only families. Families describe vocabulary, not exclusive classes.
 */
export type InteractionFamily =
  | 'transform'   // change the state of something (Frost, Douse, Growth, Parch, Blaze)
  | 'manipulate'  // change position/configuration (Move, Lift, Carry, Catch, Pound, Tremor)
  | 'traverse'    // change the player's movement possibilities (Sand, Hover, Lash, Retreat, Teleport)
  | 'perceive'    // acquire hidden information (Reveal, Mind Read)
  | 'destroy'     // remove obstacles / interrupt processes (Burst, Grind, Cyclone, Whirlwind, Halt, Force)
  | 'sustain'     // maintain the party (Cure, Ply, Wish, Revive, Restore, Cure Poison)
  | 'offense'     // battle: deal damage
  | 'enhance'     // battle: buffs / protection
  | 'disrupt'     // battle: debuffs, status, drain
  | 'summon'      // battle: charge-consuming special attacks

/**
 * How the two expressions relate:
 *  - 'context-shift'  Type I   — same identity, different function per loop (Frost)
 *  - 'same-function'  Type II  — same function in both loops (Cure)
 *  - 'field-only'     Type III — no meaningful battle use (Move)
 *  - 'battle-only'             — exists to resolve encounters (Protect)
 */
export type OverlapType = 'context-shift' | 'same-function' | 'field-only' | 'battle-only'

/** Whether a display name is settled or a placeholder open to change. */
export type NameStatus = 'final' | 'placeholder'

// ─── Combat model ────────────────────────────────────────────────────────────

export type StatusId = 'poison' | 'sleep' | 'stun' | 'bind' | 'confuse' | 'delude' | 'shielded' | 'warded'

/** Negative statuses that recovery abilities can remove. */
export const NEGATIVE_STATUSES: readonly StatusId[] = ['poison', 'sleep', 'stun', 'bind', 'confuse', 'delude']

/** Stats that buffs/debuffs move in discrete stages (−3 … +3). */
export type StageStat = 'attack' | 'defense' | 'resist' | 'accuracy'

export type BattleTargetMode =
  | 'enemy'        // currently selected enemy
  | 'all-enemies'
  | 'self'
  | 'ally'         // single party member (currently: lowest HP ally)
  | 'all-allies'
  | 'fallen-ally'

export type BattleEffect =
  | { kind: 'damage'; power: number; element: Element; physical?: boolean }
  | { kind: 'heal'; amount?: number; percent?: number }
  | { kind: 'revive'; percent: number }
  | { kind: 'stage'; stat: StageStat; stages: number; turns: number }
  | { kind: 'status'; status: StatusId; chance: number; turns: number }
  | { kind: 'cure'; statuses: StatusId[] | 'all-negative' }
  | { kind: 'drain'; ratio: number }      // heal caster for ratio × damage dealt by preceding damage effects
  | { kind: 'drain-ep'; amount: number }  // steal ability points

export interface BattleExpression {
  target: BattleTargetMode
  effects: BattleEffect[]
  /** Short line shown in menus while in battle. */
  summary: string
  /** Summon cost: elemental charges consumed (summons only). */
  charges?: number
}

// ─── Field model ─────────────────────────────────────────────────────────────

/**
 * What a field expression aims at:
 *  - 'interactable' — the nearest world object (in front of the caster) whose kind reacts to this verb
 *  - 'npc'          — the nearest NPC in range
 *  - 'self'         — the caster/party (heal, cloak, hover…)
 *  - 'area'         — every reacting interactable within `range` (Tremor)
 */
export type FieldTargetMode = 'interactable' | 'npc' | 'self' | 'area'

export interface FieldExpression {
  target: FieldTargetMode
  /** Max distance (world units) to a target. */
  range: number
  /** Optional duration for persistent self/npc effects (seconds). */
  duration?: number
  /** Handler id in AbilitySystem for self/npc effects (defaults to the ability id). */
  handler?: string
  /** Short line shown in menus while exploring. */
  summary: string
}

// ─── Definition ──────────────────────────────────────────────────────────────

export interface AbilityDefinition {
  /** Stable verb id — code, saves and interactable reactions refer to this. Never rename. */
  id: string
  /** Display name — free to change. */
  name: string
  nameStatus: NameStatus
  icon: string
  element: Element
  /** Home node in the hierarchy, e.g. ['shared', 'elemental']. */
  path: string[]
  /** Extra hierarchy nodes this ability is also listed under (e.g. combat/maintenance). */
  alsoListedUnder?: string[][]
  families: InteractionFamily[]
  overlap: OverlapType
  /** Ability-point cost. */
  cost: number
  description: string
  battle?: BattleExpression
  field?: FieldExpression
  /** Series grouping + tier for upgradable lines (Fire → Flare → …). */
  series?: string
  tier?: number
}

// ─── Hierarchy ───────────────────────────────────────────────────────────────

export interface TaxonomyNode {
  id: string
  label: string
  description?: string
  children?: TaxonomyNode[]
}

// ─── Results / events ────────────────────────────────────────────────────────

export interface AbilityResult {
  ok: boolean
  /** Human-readable outcome lines (battle log / toast). */
  messages: string[]
  /** EP actually spent. */
  spent: number
}

export type AbilityEvent =
  | { type: 'cast'; abilityId: string; context: AbilityContext; result: AbilityResult }
  | { type: 'ep-changed'; ep: number; maxEp: number }
  | { type: 'learned'; abilityId: string }
  | { type: 'status-changed'; memberId: string }
