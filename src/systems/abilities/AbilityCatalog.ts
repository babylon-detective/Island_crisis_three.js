/**
 * Ability catalog — the single data source for every ability and for the
 * nested hierarchy the menus/editor/docs render.
 *
 * Rules
 *  - `id` is the stable verb. Interactable reactions and code refer to it.
 *  - `name` is display-only and may change; `nameStatus: 'placeholder'`
 *    marks names that are still open.
 *  - Each ability has one home `path`; `alsoListedUnder` cross-lists it
 *    (e.g. healing is home in SHARED but is also listed under COMBAT ›
 *    Party maintenance).
 */
import type {
  AbilityDefinition, BattleEffect, Element, TaxonomyNode, StatusId,
} from './AbilityTypes'

// ─── Hierarchy ───────────────────────────────────────────────────────────────

export const ABILITY_TAXONOMY: TaxonomyNode = {
  id: 'abilities',
  label: 'Abilities',
  children: [
    {
      id: 'combat', label: 'Combat', description: 'Battle loop — resolve encounters.',
      children: [
        {
          id: 'offense', label: 'Offense', children: [
            { id: 'elemental', label: 'Elemental damage' },
            { id: 'single', label: 'Single-target' },
            { id: 'multi', label: 'Multi-target' },
            { id: 'physical', label: 'Physical / weapon-like' },
          ],
        },
        {
          id: 'defense', label: 'Defense', children: [
            { id: 'protection', label: 'Protection' },
            { id: 'resistance', label: 'Resistance' },
            { id: 'buffs', label: 'Buffs' },
          ],
        },
        {
          id: 'disruption', label: 'Disruption', children: [
            { id: 'status', label: 'Status effects' },
            { id: 'debuffs', label: 'Debuffs' },
            { id: 'drain', label: 'Resource draining' },
          ],
        },
        {
          id: 'maintenance', label: 'Party maintenance', children: [
            { id: 'healing', label: 'Healing' },
            { id: 'recovery', label: 'Status recovery' },
            { id: 'resurrection', label: 'Resurrection' },
          ],
        },
        {
          id: 'summon', label: 'Summoning', children: [
            { id: 'earth', label: 'Earth' },
            { id: 'water', label: 'Water' },
            { id: 'fire', label: 'Fire' },
            { id: 'wind', label: 'Wind' },
          ],
        },
      ],
    },
    {
      id: 'field', label: 'Field', description: 'Field loop — manipulate the world.',
      children: [
        { id: 'object', label: 'Object manipulation', description: 'Change spatial relationships between objects.' },
        { id: 'terrain', label: 'Terrain transformation', description: 'Change environmental state (liquid→solid, growth, destruction).' },
        { id: 'traversal', label: 'Traversal', description: 'Change how the player moves.' },
        { id: 'discovery', label: 'Discovery', description: 'Reveal information and hidden opportunities.' },
        { id: 'control', label: 'Environmental control', description: 'Clear or interrupt environmental obstacles.' },
        { id: 'transport', label: 'Transportation & encounters', description: 'Alter the cost/efficiency of exploration.' },
      ],
    },
    {
      id: 'shared', label: 'Shared', description: 'Cross-loop — one verb, both loops.',
      children: [
        { id: 'elemental', label: 'Elemental interactions', description: 'Type I — same identity, different function.' },
        { id: 'healing', label: 'Healing', description: 'Type II — restore HP in and out of battle.' },
        { id: 'recovery', label: 'Status recovery', description: 'Type II — remove conditions / revive.' },
        { id: 'contextual', label: 'Context-dependent', description: 'Defensive/status verbs with field applications.' },
      ],
    },
  ],
}

// ─── Authoring helpers ───────────────────────────────────────────────────────

const dmg = (power: number, element: Element, physical = false): BattleEffect =>
  ({ kind: 'damage', power, element, physical })
const status = (s: StatusId, chance: number, turns: number): BattleEffect =>
  ({ kind: 'status', status: s, chance, turns })

const MAINT_HEAL = [['combat', 'maintenance', 'healing']]
const MAINT_RECOVERY = [['combat', 'maintenance', 'recovery']]

// ─── Definitions ─────────────────────────────────────────────────────────────

export const ABILITY_DEFINITIONS: AbilityDefinition[] = [
  // ═══ SHARED › Elemental interactions (Type I — context shift) ═══════════════
  {
    id: 'growth', name: 'Growth', nameStatus: 'final', icon: '🌱', element: 'earth',
    path: ['shared', 'elemental'], alsoListedUnder: [['field', 'terrain'], ['combat', 'offense', 'elemental']],
    families: ['transform', 'offense'], overlap: 'context-shift', cost: 4,
    description: 'Accelerates plant growth.',
    battle: { target: 'enemy', effects: [dmg(11, 'earth')], summary: 'Earth damage — lashing roots.' },
    field: { target: 'interactable', range: 6, summary: 'Grow a sprout into a climbable vine.' },
  },
  {
    id: 'frost', name: 'Frost', nameStatus: 'final', icon: '❄️', element: 'water',
    path: ['shared', 'elemental'], alsoListedUnder: [['field', 'terrain'], ['combat', 'offense', 'elemental']],
    families: ['transform', 'offense'], overlap: 'context-shift', cost: 5,
    description: 'Freezes liquid.',
    battle: { target: 'enemy', effects: [dmg(13, 'water')], summary: 'Ice damage to one enemy.' },
    field: { target: 'interactable', range: 6, summary: 'Freeze a puddle into an ice pillar platform.' },
  },
  {
    id: 'douse', name: 'Douse', nameStatus: 'final', icon: '🌧', element: 'water',
    path: ['shared', 'elemental'], alsoListedUnder: [['field', 'terrain'], ['combat', 'offense', 'elemental']],
    families: ['transform', 'offense'], overlap: 'context-shift', cost: 3,
    description: 'Summons a small rain cloud.',
    battle: { target: 'enemy', effects: [dmg(9, 'water')], summary: 'Water damage to one enemy.' },
    field: { target: 'interactable', range: 7, summary: 'Extinguish flames; fill dry basins.' },
  },
  {
    id: 'whirlwind', name: 'Whirlwind', nameStatus: 'final', icon: '🌀', element: 'wind',
    path: ['shared', 'elemental'], alsoListedUnder: [['field', 'control'], ['combat', 'offense', 'multi']],
    families: ['destroy', 'offense'], overlap: 'context-shift', cost: 5,
    description: 'A spiralling gust.',
    battle: { target: 'all-enemies', effects: [dmg(8, 'wind')], summary: 'Wind damage to all enemies.' },
    field: { target: 'interactable', range: 7, summary: 'Disperse piles of leaves.' },
  },

  // ═══ SHARED › Healing (Type II) ═══════════════════════════════════════════
  {
    id: 'cure', name: 'Cure', nameStatus: 'final', icon: '💚', element: 'water',
    path: ['shared', 'healing'], alsoListedUnder: MAINT_HEAL, families: ['sustain'], overlap: 'same-function', cost: 3,
    description: 'Restores HP to one ally.', series: 'cure', tier: 1,
    battle: { target: 'ally', effects: [{ kind: 'heal', amount: 12 }], summary: 'Restore 12 HP to one ally.' },
    field: { target: 'self', range: 0, handler: 'party-heal', summary: 'Restore 12 HP.' },
  },
  {
    id: 'ply', name: 'Ply', nameStatus: 'placeholder', icon: '🤲', element: 'earth',
    path: ['shared', 'healing'], alsoListedUnder: MAINT_HEAL, families: ['sustain'], overlap: 'same-function', cost: 4,
    description: 'Restores a portion of max HP to one ally.', series: 'ply', tier: 1,
    battle: { target: 'ally', effects: [{ kind: 'heal', percent: 50 }], summary: 'Restore 50% HP to one ally.' },
    field: { target: 'self', range: 0, handler: 'party-heal', summary: 'Restore 50% HP.' },
  },
  {
    id: 'wish', name: 'Wish', nameStatus: 'placeholder', icon: '✨', element: 'water',
    path: ['shared', 'healing'], alsoListedUnder: MAINT_HEAL, families: ['sustain'], overlap: 'same-function', cost: 8,
    description: 'Restores HP to the whole party.',
    battle: { target: 'all-allies', effects: [{ kind: 'heal', percent: 35 }], summary: 'Restore 35% HP to the party.' },
    field: { target: 'self', range: 0, handler: 'party-heal', summary: 'Restore 35% HP to the party.' },
  },

  // ═══ SHARED › Status recovery (Type II) ═══════════════════════════════════
  {
    id: 'cure-poison', name: 'Cure Poison', nameStatus: 'final', icon: '🧪', element: 'water',
    path: ['shared', 'recovery'], alsoListedUnder: MAINT_RECOVERY, families: ['sustain'], overlap: 'same-function', cost: 2,
    description: 'Removes poison.',
    battle: { target: 'ally', effects: [{ kind: 'cure', statuses: ['poison'] }], summary: 'Remove poison from one ally.' },
    field: { target: 'self', range: 0, handler: 'party-cure', summary: 'Remove poison.' },
  },
  {
    id: 'restore', name: 'Restore', nameStatus: 'placeholder', icon: '🔆', element: 'wind',
    path: ['shared', 'recovery'], alsoListedUnder: MAINT_RECOVERY, families: ['sustain'], overlap: 'same-function', cost: 3,
    description: 'Removes sleep, stun, bind, confusion and delusion.',
    battle: { target: 'ally', effects: [{ kind: 'cure', statuses: ['sleep', 'stun', 'bind', 'confuse', 'delude'] }], summary: 'Remove disabling conditions.' },
    field: { target: 'self', range: 0, handler: 'party-cure', summary: 'Remove disabling conditions.' },
  },
  {
    id: 'revive', name: 'Revive', nameStatus: 'final', icon: '🕊', element: 'earth',
    path: ['shared', 'recovery'], alsoListedUnder: [['combat', 'maintenance', 'resurrection']],
    families: ['sustain'], overlap: 'same-function', cost: 12,
    description: 'Restores a fallen ally.',
    battle: { target: 'fallen-ally', effects: [{ kind: 'revive', percent: 50 }], summary: 'Revive a fallen ally at 50% HP.' },
    field: { target: 'self', range: 0, handler: 'party-revive', summary: 'Revive a fallen ally at 50% HP.' },
  },

  // ═══ SHARED › Context-dependent ═══════════════════════════════════════════
  {
    id: 'sleep', name: 'Sleep', nameStatus: 'final', icon: '💤', element: 'water',
    path: ['shared', 'contextual'], alsoListedUnder: [['combat', 'disruption', 'status']],
    families: ['disrupt'], overlap: 'context-shift', cost: 4,
    description: 'Induces sleep.',
    battle: { target: 'enemy', effects: [status('sleep', 0.65, 3)], summary: 'May put one enemy to sleep.' },
    field: { target: 'npc', range: 7, duration: 20, summary: 'Put a nearby NPC to sleep — slip past patrols.' },
  },
  {
    id: 'halt', name: 'Halt', nameStatus: 'final', icon: '⏸', element: 'neutral',
    path: ['shared', 'contextual'], alsoListedUnder: [['field', 'control'], ['combat', 'disruption', 'status']],
    families: ['destroy', 'disrupt'], overlap: 'context-shift', cost: 4,
    description: 'Temporal interruption.',
    battle: { target: 'enemy', effects: [status('stun', 0.5, 1)], summary: 'May freeze one enemy in time for a turn.' },
    field: { target: 'interactable', range: 10, duration: 8, summary: 'Stop a moving object.' },
  },

  // ═══ FIELD › Object manipulation (Type III) ════════════════════════════════
  {
    id: 'move', name: 'Move', nameStatus: 'final', icon: '✋', element: 'neutral',
    path: ['field', 'object'], families: ['manipulate'], overlap: 'field-only', cost: 1,
    description: 'Push objects horizontally and reposition stones.',
    field: { target: 'interactable', range: 5, summary: 'Push an object one step away from you.' },
  },
  {
    id: 'lift', name: 'Lift', nameStatus: 'final', icon: '🫴', element: 'neutral',
    path: ['field', 'object'], families: ['manipulate'], overlap: 'field-only', cost: 3,
    description: 'Raise heavy objects vertically.',
    field: { target: 'interactable', range: 6, duration: 12, summary: 'Raise a boulder to walk beneath it.' },
  },
  {
    id: 'carry', name: 'Carry', nameStatus: 'final', icon: '📦', element: 'neutral',
    path: ['field', 'object'], families: ['manipulate'], overlap: 'field-only', cost: 2,
    description: 'Pick up and move light objects. Cast again to set it down.',
    field: { target: 'interactable', range: 5, handler: 'carry', summary: 'Pick up / put down a light object.' },
  },
  {
    id: 'catch', name: 'Catch', nameStatus: 'final', icon: '🧲', element: 'neutral',
    path: ['field', 'object'], families: ['manipulate'], overlap: 'field-only', cost: 1,
    description: 'Pull small, distant objects toward the player.',
    field: { target: 'interactable', range: 14, summary: 'Pull a distant item to you.' },
  },
  {
    id: 'pound', name: 'Pound', nameStatus: 'final', icon: '🔨', element: 'earth',
    path: ['field', 'object'], families: ['manipulate'], overlap: 'field-only', cost: 3,
    description: 'Drive objects downward into the ground.',
    field: { target: 'interactable', range: 5, summary: 'Drive a pillar into the ground.' },
  },
  {
    id: 'tremor', name: 'Tremor', nameStatus: 'final', icon: '〰', element: 'earth',
    path: ['field', 'control'], families: ['manipulate'], overlap: 'field-only', cost: 3,
    description: 'Shakes objects to trigger movement or dislodge items.',
    field: { target: 'area', range: 7, summary: 'Shake everything loose nearby.' },
  },

  // ═══ FIELD › Terrain transformation (Type III) ════════════════════════════
  {
    id: 'parch', name: 'Parch', nameStatus: 'final', icon: '☀️', element: 'fire',
    path: ['field', 'terrain'], families: ['transform'], overlap: 'field-only', cost: 3,
    description: 'Evaporates standing water.',
    field: { target: 'interactable', range: 7, summary: 'Evaporate a puddle or pool.' },
  },
  {
    id: 'burst', name: 'Burst', nameStatus: 'final', icon: '💥', element: 'fire',
    path: ['field', 'terrain'], families: ['destroy'], overlap: 'field-only', cost: 4,
    description: 'Explodes cracked objects.',
    field: { target: 'interactable', range: 7, summary: 'Blow apart a cracked wall.' },
  },
  {
    id: 'grind', name: 'Grind', nameStatus: 'final', icon: '⚙️', element: 'earth',
    path: ['field', 'terrain'], families: ['destroy'], overlap: 'field-only', cost: 5,
    description: 'Pulverizes large objects.',
    field: { target: 'interactable', range: 5, summary: 'Pulverize a large boulder.' },
  },
  {
    id: 'blaze', name: 'Blaze', nameStatus: 'final', icon: '🔥', element: 'fire',
    path: ['field', 'terrain'], families: ['transform'], overlap: 'field-only', cost: 3,
    description: 'Manipulates existing flames (distinct from the offensive Fire line).',
    field: { target: 'interactable', range: 8, summary: 'Redirect a flame onto something flammable.' },
  },

  // ═══ FIELD › Traversal (Type III) ══════════════════════════════════════════
  {
    id: 'sand', name: 'Sand', nameStatus: 'placeholder', icon: '⏳', element: 'earth',
    path: ['field', 'traversal'], families: ['traverse'], overlap: 'field-only', cost: 2,
    description: 'Sink into sand and travel beneath it. Cast again to surface.',
    field: { target: 'self', range: 0, duration: 20, summary: 'Sink into sand — fast, hidden, pass sand gates.' },
  },
  {
    id: 'hover', name: 'Hover', nameStatus: 'final', icon: '🎈', element: 'wind',
    path: ['field', 'traversal'], families: ['traverse'], overlap: 'field-only', cost: 3,
    description: 'Float over gaps and obstacles.',
    field: { target: 'self', range: 0, duration: 6, summary: 'Float — glide over gaps.' },
  },
  {
    id: 'lash', name: 'Lash', nameStatus: 'final', icon: '🪢', element: 'wind',
    path: ['field', 'traversal'], families: ['traverse'], overlap: 'field-only', cost: 2,
    description: 'Creates a rope between anchors to cross gaps.',
    field: { target: 'interactable', range: 5, summary: 'Tie a rope to an anchor and cross.' },
  },

  // ═══ FIELD › Discovery (Type III) ══════════════════════════════════════════
  {
    id: 'reveal', name: 'Reveal', nameStatus: 'final', icon: '👁', element: 'wind',
    path: ['field', 'discovery'], families: ['perceive'], overlap: 'field-only', cost: 1,
    description: 'Reveals hidden objects, invisible features, concealed truths.',
    field: { target: 'self', range: 18, duration: 15, summary: 'Show hidden objects nearby.' },
  },
  {
    id: 'mind-read', name: 'Mind Read', nameStatus: 'final', icon: '💭', element: 'wind',
    path: ['field', 'discovery'], families: ['perceive'], overlap: 'field-only', cost: 1,
    description: "Reads an NPC's thoughts.",
    field: { target: 'npc', range: 8, summary: 'Read the thoughts of a nearby NPC.' },
  },
  {
    id: 'force', name: 'Force', nameStatus: 'final', icon: '👊', element: 'earth',
    path: ['field', 'discovery'], families: ['destroy'], overlap: 'field-only', cost: 2,
    description: 'Projects a force wave that strikes distant objects.',
    field: { target: 'interactable', range: 12, summary: 'Strike a distant switch or object.' },
  },

  // ═══ FIELD › Environmental control (Type III) ══════════════════════════════
  {
    id: 'cyclone', name: 'Cyclone', nameStatus: 'final', icon: '🌪', element: 'wind',
    path: ['field', 'control'], families: ['destroy'], overlap: 'field-only', cost: 3,
    description: 'Scatters weeds and clears vegetation.',
    field: { target: 'area', range: 5, summary: 'Clear weeds around you.' },
  },
  {
    id: 'cloak', name: 'Cloak', nameStatus: 'final', icon: '🌑', element: 'neutral',
    path: ['field', 'control'], families: ['traverse'], overlap: 'field-only', cost: 3,
    description: 'Hides the caster in shadows.',
    field: { target: 'self', range: 0, duration: 15, summary: 'Become hidden — enemies ignore you.' },
  },

  // ═══ FIELD › Transportation & encounters (Type III) ════════════════════════
  {
    id: 'retreat', name: 'Retreat', nameStatus: 'final', icon: '↩️', element: 'wind',
    path: ['field', 'transport'], families: ['traverse'], overlap: 'field-only', cost: 6,
    description: 'Returns to the area entrance.',
    field: { target: 'self', range: 0, summary: 'Return to the area entrance.' },
  },
  {
    id: 'teleport', name: 'Teleport', nameStatus: 'final', icon: '🚪', element: 'wind',
    path: ['field', 'transport'], families: ['traverse'], overlap: 'field-only', cost: 8,
    description: 'Travel between discovered teleport points.',
    field: { target: 'self', range: 0, summary: 'Warp to a discovered teleport point.' },
  },
  {
    id: 'avoid', name: 'Avoid', nameStatus: 'final', icon: '🚷', element: 'neutral',
    path: ['field', 'transport'], families: ['traverse'], overlap: 'field-only', cost: 4,
    description: 'Reduces encounter frequency.',
    field: { target: 'self', range: 0, duration: 90, summary: 'Hostiles notice you far less for a while.' },
  },
  {
    id: 'scoop', name: 'Scoop', nameStatus: 'placeholder', icon: '⛏', element: 'earth',
    path: ['field', 'transport'], alsoListedUnder: [['field', 'discovery']],
    families: ['manipulate', 'perceive'], overlap: 'field-only', cost: 1,
    description: 'Digs soft ground to uncover hidden objects.',
    field: { target: 'interactable', range: 3, summary: 'Dig up soft ground.' },
  },

  // ═══ COMBAT › Offense ══════════════════════════════════════════════════════
  // Elemental series (tiered lines; names are placeholders for the series identity)
  ...elementalSeries('earth', '🪨', [['quake', 'Quake', 'all-enemies', 7, 4], ['quake-2', 'Earthquake', 'all-enemies', 12, 8]]),
  ...elementalSeries('water', '💧', [['ice', 'Ice', 'enemy', 12, 4], ['ice-2', 'Ice Horn', 'enemy', 20, 9]]),
  ...elementalSeries('fire', '🔥', [['fire', 'Fire', 'enemy', 12, 4], ['flare', 'Flare', 'all-enemies', 9, 7]]),
  ...elementalSeries('wind', '⚡', [['spark', 'Spark', 'enemy', 11, 4], ['plasma', 'Plasma', 'all-enemies', 10, 8]]),
  {
    id: 'spire', name: 'Spire', nameStatus: 'placeholder', icon: '🗡', element: 'earth',
    path: ['combat', 'offense', 'single'], families: ['offense'], overlap: 'battle-only', cost: 7,
    description: 'A single crushing spike.',
    battle: { target: 'enemy', effects: [dmg(22, 'earth')], summary: 'Heavy earth damage to one enemy.' },
  },
  {
    id: 'sky-blade', name: 'Sky Blade', nameStatus: 'placeholder', icon: '⚔️', element: 'neutral',
    path: ['combat', 'offense', 'single'], families: ['offense'], overlap: 'battle-only', cost: 9,
    description: 'Signature single-target strike.',
    battle: { target: 'enemy', effects: [dmg(26, 'neutral', true)], summary: 'Massive physical strike.' },
  },
  {
    id: 'supernova', name: 'Supernova', nameStatus: 'placeholder', icon: '☄️', element: 'fire',
    path: ['combat', 'offense', 'multi'], families: ['offense'], overlap: 'battle-only', cost: 14,
    description: 'Area annihilation.',
    battle: { target: 'all-enemies', effects: [dmg(17, 'fire')], summary: 'Heavy fire damage to all enemies.' },
  },
  {
    id: 'thorn-strike', name: 'Thorn Strike', nameStatus: 'placeholder', icon: '🌵', element: 'earth',
    path: ['combat', 'offense', 'physical'], families: ['offense'], overlap: 'battle-only', cost: 3,
    description: 'Weapon-like ability scaled by attack.',
    battle: { target: 'enemy', effects: [dmg(12, 'earth', true)], summary: 'Physical earth strike.' },
  },

  // ═══ COMBAT › Defense ══════════════════════════════════════════════════════
  stageAbility('protect', 'Protect', '🛡', 'protection', 'defense', 1, 3, 'Raise party defense.', 'protect', 1),
  stageAbility('protect-aura', 'Protect Aura', '🛡', 'protection', 'defense', 2, 6, 'Greatly raise party defense.', 'protect', 2),
  stageAbility('resist', 'Resist', '🔰', 'resistance', 'resist', 1, 3, 'Raise elemental resistance.', 'resist', 1),
  stageAbility('resist-aura', 'Resist Aura', '🔰', 'resistance', 'resist', 2, 6, 'Greatly raise elemental resistance.', 'resist', 2),
  stageAbility('impact', 'Impact', '💪', 'buffs', 'attack', 1, 4, 'Raise attack.', 'impact', 1),
  stageAbility('high-impact', 'High Impact', '💪', 'buffs', 'attack', 2, 7, 'Greatly raise attack.', 'impact', 2),
  {
    id: 'guard', name: 'Guard', nameStatus: 'placeholder', icon: '🧱', element: 'neutral',
    path: ['combat', 'defense', 'protection'], families: ['enhance'], overlap: 'battle-only', cost: 2,
    description: 'Halve incoming damage for a turn.',
    battle: { target: 'self', effects: [status('shielded', 1, 1)], summary: 'Halve the next hit.' },
  },
  {
    id: 'ward', name: 'Ward', nameStatus: 'placeholder', icon: '🔮', element: 'neutral',
    path: ['combat', 'defense', 'protection'], families: ['enhance'], overlap: 'battle-only', cost: 3,
    description: 'Blocks the next status affliction.',
    battle: { target: 'self', effects: [status('warded', 1, 4)], summary: 'Block the next status effect.' },
  },

  // ═══ COMBAT › Disruption ═══════════════════════════════════════════════════
  debuff('debilitate', 'Debilitate', '🔻', 'defense', 'Lower enemy defense.'),
  debuff('weaken', 'Weaken', '🫥', 'resist', 'Lower enemy elemental resistance.'),
  {
    id: 'drain', name: 'Drain', nameStatus: 'final', icon: '🩸', element: 'neutral',
    path: ['combat', 'disruption', 'drain'], families: ['disrupt', 'offense'], overlap: 'battle-only', cost: 5,
    description: 'Absorb enemy HP.',
    battle: { target: 'enemy', effects: [dmg(10, 'neutral'), { kind: 'drain', ratio: 1 }], summary: 'Damage and absorb HP.' },
  },
  {
    id: 'ep-drain', name: 'Ability Drain', nameStatus: 'placeholder', icon: '🔋', element: 'neutral',
    path: ['combat', 'disruption', 'drain'], families: ['disrupt'], overlap: 'battle-only', cost: 0,
    description: 'Absorb enemy ability points.',
    battle: { target: 'enemy', effects: [{ kind: 'drain-ep', amount: 5 }], summary: 'Steal 5 EP.' },
  },
  statusAbility('bind', 'Bind', '⛓', 'bind', 0.6, 3, 'Restrict enemy actions.'),
  statusAbility('stun', 'Stun', '💫', 'stun', 0.45, 1, 'Prevent enemy actions.'),
  statusAbility('delude', 'Delude', '🌫', 'delude', 0.7, 3, 'Impair enemy accuracy.'),
  statusAbility('confuse', 'Confuse', '😵', 'confuse', 0.55, 3, 'Disrupt enemy behaviour.'),
  statusAbility('venom', 'Venom', '☠️', 'poison', 0.75, 4, 'Poison an enemy.'),

  // ═══ COMBAT › Summoning ════════════════════════════════════════════════════
  summon('summon-earth', 'Titan', '🗿', 'earth', 34),
  summon('summon-water', 'Leviathan', '🐋', 'water', 34),
  summon('summon-fire', 'Phoenix', '🐦‍🔥', 'fire', 34),
  summon('summon-wind', 'Thunderbird', '🦅', 'wind', 34),
]

// ─── Builders (keep the table above readable) ────────────────────────────────

type SeriesRow = [id: string, name: string, target: 'enemy' | 'all-enemies', power: number, cost: number]

function elementalSeries(element: Element, icon: string, rows: SeriesRow[]): AbilityDefinition[] {
  return rows.map(([id, name, target, power, cost], i) => ({
    id, name, nameStatus: 'placeholder', icon, element,
    path: ['combat', 'offense', 'elemental'],
    alsoListedUnder: [['combat', 'offense', target === 'enemy' ? 'single' : 'multi']],
    families: ['offense'], overlap: 'battle-only', cost,
    description: `${capitalize(element)} series, tier ${i + 1}.`,
    series: `${element}-series`, tier: i + 1,
    battle: {
      target, effects: [dmg(power, element)],
      summary: `${capitalize(element)} damage to ${target === 'enemy' ? 'one enemy' : 'all enemies'}.`,
    },
  }))
}

function stageAbility(
  id: string, name: string, icon: string, node: string,
  stat: 'attack' | 'defense' | 'resist', stages: number, cost: number, description: string,
  series: string, tier: number,
): AbilityDefinition {
  return {
    id, name, nameStatus: 'placeholder', icon, element: 'neutral',
    path: ['combat', 'defense', node], families: ['enhance'], overlap: 'battle-only', cost,
    description, series, tier,
    battle: { target: 'all-allies', effects: [{ kind: 'stage', stat, stages, turns: 4 }], summary: `${stat} +${stages} for 4 turns.` },
  }
}

function debuff(id: string, name: string, icon: string, stat: 'defense' | 'resist', description: string): AbilityDefinition {
  return {
    id, name, nameStatus: 'final', icon, element: 'neutral',
    path: ['combat', 'disruption', 'debuffs'], families: ['disrupt'], overlap: 'battle-only', cost: 3,
    description,
    battle: { target: 'enemy', effects: [{ kind: 'stage', stat, stages: -1, turns: 4 }], summary: `Enemy ${stat} −1 for 4 turns.` },
  }
}

function statusAbility(id: string, name: string, icon: string, s: StatusId, chance: number, turns: number, description: string): AbilityDefinition {
  return {
    id, name, nameStatus: 'final', icon, element: 'neutral',
    path: ['combat', 'disruption', 'status'], families: ['disrupt'], overlap: 'battle-only', cost: 4,
    description,
    battle: { target: 'enemy', effects: [status(s, chance, turns)], summary: `${Math.round(chance * 100)}% chance: ${s} (${turns} turn${turns === 1 ? "" : "s"}).` },
  }
}

function summon(id: string, name: string, icon: string, element: Element, power: number): AbilityDefinition {
  return {
    id, name, nameStatus: 'placeholder', icon, element,
    path: ['combat', 'summon', element], families: ['summon', 'offense'], overlap: 'battle-only', cost: 0,
    description: `Consumes 3 ${element} charges. Charges build when you cast ${element} abilities in battle.`,
    battle: {
      target: 'all-enemies', charges: 3, effects: [dmg(power, element)],
      summary: `Massive ${element} damage to all enemies (3 charges).`,
    },
  }
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// ─── Lookups ─────────────────────────────────────────────────────────────────

/** Starter kit when `learnAllOnStart` is off. */
export const STARTER_ABILITIES = [
  'cure', 'frost', 'douse', 'growth', 'whirlwind', 'move', 'reveal', 'mind-read', 'catch', 'fire',
]

export function findTaxonomyNode(path: string[]): TaxonomyNode | null {
  let node: TaxonomyNode | undefined = ABILITY_TAXONOMY
  for (const id of path) {
    node = node?.children?.find(c => c.id === id)
    if (!node) return null
  }
  return node
}

export function pathLabel(path: string[]): string {
  const labels: string[] = []
  let node: TaxonomyNode | undefined = ABILITY_TAXONOMY
  for (const id of path) {
    node = node?.children?.find(c => c.id === id)
    labels.push(node?.label ?? id)
  }
  return labels.join(' › ')
}

/** Validates the catalog (unique ids, valid paths, expression presence). Returns problems. */
export function validateCatalog(defs: AbilityDefinition[] = ABILITY_DEFINITIONS): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const d of defs) {
    if (seen.has(d.id)) problems.push(`duplicate id "${d.id}"`)
    seen.add(d.id)
    for (const p of [d.path, ...(d.alsoListedUnder ?? [])]) {
      if (!findTaxonomyNode(p)) problems.push(`"${d.id}" has unknown path ${p.join('/')}`)
    }
    if (!d.battle && !d.field) problems.push(`"${d.id}" has no expression`)
    if (d.overlap === 'battle-only' && d.field) problems.push(`"${d.id}" is battle-only but has a field expression`)
    if (d.overlap === 'field-only' && d.battle) problems.push(`"${d.id}" is field-only but has a battle expression`)
    if ((d.overlap === 'context-shift' || d.overlap === 'same-function') && (!d.battle || !d.field)) {
      problems.push(`"${d.id}" is cross-loop but lacks an expression`)
    }
  }
  return problems
}
