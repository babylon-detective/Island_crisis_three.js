# Ability System

Abilities are a **reusable interaction vocabulary**, not separate spell lists.
The player learns a verb once, then finds new uses for it as the world gets more
complex. The same verb can act on enemies in a battle and on the world in the field:

```
FROST
│
├── Battle context
│   └── Apply ice damage to an enemy
│
└── Field context
    └── Convert a water puddle into an ice pillar (a climbable platform)
```

In the field the player keeps asking: *Can I move this? Freeze this? Grow
something here? Reveal something hidden? Change the terrain? Reach that platform?*

Source: `src/systems/abilities/`.

---

## 1. Three layers

| Layer | Loop | Purpose |
|---|---|---|
| **Combat** | Battle loop | Resolve encounters: damage, healing, buffs and debuffs, statuses, tactics. |
| **Field** | Field loop | Manipulate the world: objects, terrain, traversal, discovery, NPCs, transport. |
| **Shared** | Cross-loop | One verb that works in both loops, sometimes with a completely different effect. |

The Shared layer is the important one. It is what turns two spell lists into a
single vocabulary.

---

## 2. Naming policy

Every ability has two names:

* **`id`**: the stable verb (`frost`, `lift`, `mind-read`). Code, interactable
  reactions, save data and console helpers all refer to the id. **Never rename it.**
* **`name`**: a display name only. Some names are still open to change. They are
  flagged with `nameStatus: 'placeholder'` and shown with a *name TBD* tag in the
  menu. You can rename at runtime: `abilities.rename('ice-2', 'Glacier Lance')`.
  The debug editor has the same feature under **Abilities › Catalog**.

The hierarchy position (`path`), interaction families and core function are the
design contract. Display names can change freely without breaking the system.
In the tables below, *(TBD)* marks a placeholder name.

---

## 3. Hierarchy

Each ability has **one home** (`path`). It may also be cross-listed elsewhere
(`alsoListedUnder`). Healing, for example, lives in SHARED but also appears under
COMBAT › Party maintenance.

```
ABILITIES
│
├── COMBAT  (battle loop)
│   ├── Offense
│   │   ├── Elemental damage
│   │   ├── Single-target
│   │   ├── Multi-target
│   │   └── Physical / weapon-like
│   ├── Defense
│   │   ├── Protection
│   │   ├── Resistance
│   │   └── Buffs
│   ├── Disruption
│   │   ├── Status effects
│   │   ├── Debuffs
│   │   └── Resource draining
│   ├── Party maintenance        (cross-listed from SHARED)
│   │   ├── Healing
│   │   ├── Status recovery
│   │   └── Resurrection
│   └── Summoning
│       └── Earth · Water · Fire · Wind
│
├── FIELD  (field loop)
│   ├── A. Object manipulation
│   ├── B. Terrain transformation
│   ├── C. Traversal
│   ├── D. Discovery
│   ├── E. Environmental control
│   └── F. Transportation & encounters
│
└── SHARED  (cross-loop)
    ├── Elemental interactions   (Type I: same identity, different function)
    ├── Healing                  (Type II: same function)
    ├── Status recovery          (Type II)
    └── Context-dependent effects (defensive / status verbs with field uses)
```

The tree lives in `ABILITY_TAXONOMY` (`AbilityCatalog.ts`). The menu and the
debug editor render directly from that data.

### Elements

There are four elements plus `neutral`: **earth, water, fire, wind**. The rules
are:

* **Opposed pairs** (earth ↔ wind and water ↔ fire) deal ×1.5 damage.
* The **same element** deals ×0.5 damage.
* An enemy's element comes from its id (`elementForId`).
* Every elemental damage cast adds **+1 summon charge** for that element.

---

## 4. Field abilities

Field abilities aim at the **nearest matching interactable in front of the
player**. If an ability has no target it **misses**, and by default a miss costs
no EP (`consumeOnMiss: false`).

### A. Object manipulation
These abilities change spatial relationships between objects. The environment
itself stays the same.

| Ability | Interaction | Puzzle function | Combat overlap |
|---|---|---|---|
| **Move** | Horizontal displacement | Push blocks and crates; throw switches | None |
| **Lift** | Vertical displacement | Raise a heavy stone and walk beneath it | None |
| **Carry** | Object transport | Pick up a light crate, then cast again to put it down (it can weigh down plates) | None |
| **Catch** | Remote retrieval | Pull a distant item orb to the player | None |
| **Pound** | Vertical compression | Drive a raised pillar into the ground | None |

### B. Terrain transformation
These abilities change **environmental state**: liquid becomes solid, water
disappears, plants grow, structures are destroyed.

| Ability | Interaction | Puzzle function | Combat overlap |
|---|---|---|---|
| **Growth** | Biological growth | Sprout becomes a climbable vine | **Yes** (Type I) |
| **Frost** | Liquid → solid | Puddle becomes a walkable, climbable ice pillar | **Yes** (Type I) |
| **Douse** | Water application | Put out fires; refill dry puddles | **Yes** (Type I) |
| **Parch** | Liquid removal | Evaporate a puddle or melted ice | None |
| **Burst** | Structural destruction | Blow apart cracked walls | None |
| **Grind** | Structural destruction | Pulverise large boulders | None |
| **Blaze** | Fire manipulation | Redirect an existing flame onto brambles, or melt ice | None. This is *not* the offensive Fire. |

### C. Traversal
These abilities change how the player moves.

| Ability | Interaction | Puzzle function | Combat overlap |
|---|---|---|---|
| **Sand** *(TBD)* | Terrain immersion | Sink into sand: move faster, stay hidden, pass sand gates | None |
| **Hover** | Altered locomotion | Lower gravity and a capped fall speed let you glide over gaps | None |
| **Lash** | Anchor traversal | Tie a rope to an anchor post and cross the gap in an arc | None |

### D. Discovery
These abilities reveal information or hidden opportunities.

| Ability | Interaction | Puzzle function | Combat overlap |
|---|---|---|---|
| **Reveal** | Perception | Temporarily show hidden interactables nearby | None |
| **Mind Read** | Information extraction | Read the thoughts of a nearby NPC (`registerThoughts`) | None |
| **Force** | Remote activation | Strike a distant switch, block or pillar | None. The field version is environmental. |

### E. Environmental control
These abilities clear or interrupt obstacles.

| Ability | Interaction type | What changes | Combat overlap |
|---|---|---|---|
| **Whirlwind** | Dispersal | Leaf piles, weeds; blows item orbs toward the player | **Yes**, a wind attack (Type I) |
| **Cyclone** | Clearing | Weeds and leaf piles around the player | None |
| **Tremor** | Physical disturbance | Shakes blocks and crates loose; drops fruit from trees | None |
| **Halt** | Temporal interruption | Stops a moving platform or object | Yes (contextual) |
| **Cloak** | Visibility manipulation | Player turns translucent and hostiles ignore them | None |

### F. Transportation & encounters
These don't solve puzzles. They change the **cost, accessibility and efficiency**
of exploration.

| Ability | Effect |
|---|---|
| **Retreat** | Return to the area entrance (the retreat point) |
| **Teleport** | Warp to a discovered (attuned) teleport pad; opens a destination list |
| **Avoid** | Reduces hostile awareness range and the encounter trigger rate for a while |
| **Scoop** *(TBD)* | Dig a soft-ground spot to uncover a hidden item |

---

## 5. Combat abilities

Battle abilities are reached through the **ABL ✨** battle action, or by
toggling the quick menu (`J` / gamepad `X`) and pressing ▲ to switch to the
Abilities ring. If the ability targets one enemy and the encounter has more
than one, the battle moves to the target step: ◀ ▶ picks an enemy or `↩ Back`,
and confirm (`K` / `A`) casts. Each cast takes the player's turn, and the enemy
acts afterwards.

### A. Direct damage
| Subcategory | Abilities |
|---|---|
| Elemental (series) | Quake → Earthquake *(TBD)* · Ice → Ice Horn *(TBD)* · Fire → Flare *(TBD)* · Spark → Plasma *(TBD)* |
| Single-target | Spire, Sky Blade *(TBD)* |
| Multi-target | Supernova *(TBD)*, plus the Type I Whirlwind |
| Physical / weapon-like | Thorn Strike *(TBD)* |

### B. Defense & enhancement
| Subcategory | Ability | Effect |
|---|---|---|
| Defense enhancement | Protect / Protect Aura | Defense +1 / +2 stages for 4 turns |
| Resistance enhancement | Resist / Resist Aura | Elemental resistance +1 / +2 stages |
| Offensive enhancement | Impact / High Impact | Attack +1 / +2 stages |
| Protection | Guard | Halves the next incoming hit (`shielded`) |
| Special defense | Ward | Blocks the next negative status (`warded`) |

The defense and enhancement display names are currently placeholders.

### C. Enemy weakening & disruption
| Ability | Effect |
|---|---|
| Debilitate | Enemy defense −1 stage |
| Weaken | Enemy resistance −1 stage |
| Drain | Damage, and absorb HP |
| Ability Drain *(TBD)* | Steal EP |
| Bind | Restrict actions (enemy may lose its turn) |
| Sleep | Incapacitate. A hit can wake the target. (Shared, see §6.) |
| Delude | Impair accuracy (40% miss chance) |
| Stun | Prevent action for a turn |
| Confuse | Enemy may hit itself |
| Venom | Inflict poison |

### D. Status recovery & resurrection
Restore, Cure Poison and Revive are **cross-loop**. They live in SHARED and are
cross-listed here (see §6).

### E. Summoning
Summons are not EP spells. They spend **3 elemental charges**, and you earn
charges by casting elemental damage of that element. This is a strategic layer
that has nothing to do with field puzzles.

| Element | Summon *(all TBD)* |
|---|---|
| Earth | Titan |
| Water | Leviathan |
| Fire | Phoenix |
| Wind | Thunderbird |

### Status & stage rules (`StatusEffects.ts`)
* **Stages** are attack, defense and resist. Each is clamped to ±3, and each stage
  scales by ×1.25.
* **Statuses** are poison, sleep, stun, bind, confuse, delude, shielded and warded.
  Each lasts a set number of turns and ticks down at the end of every round.
* **Poison** carries into the field. It deals 1 HP every 4 s (`fieldPoisonInterval`)
  and never drops HP below 1.
* Enemies can also inflict statuses on the player (`enemyAfflictChance`).
* Leaving a battle clears the battle-only statuses and stages.

---

## 6. Shared (cross-loop) abilities

### Type I — same ability, different function
The ability keeps its elemental identity, but what it does depends on the
context.

| Ability | Battle function | Field function |
|---|---|---|
| Growth | Earth damage (lashing roots) | Grow a sprout into a climbable vine |
| Frost | Ice damage | Freeze a puddle into an ice pillar |
| Douse | Water damage | Extinguish flames; refill dry basins |
| Whirlwind | Wind damage to all enemies | Disperse leaves and clear weeds |

**Context-dependent** (defensive or status verbs with a field use):

| Ability | Battle | Field |
|---|---|---|
| Sleep | Put an enemy to sleep | Put a nearby NPC to sleep and slip past patrols |
| Halt | Freeze an enemy in time for a turn | Stop a moving object |

### Type II — same ability, same function
The function doesn't change. Only the context in which the player needs it does.
Together these abilities form the **party maintenance** subsystem:

1. Restore HP.
2. Remove negative conditions.
3. Restore party availability after incapacitation.

| Ability | Battle | Field |
|---|---|---|
| Cure | Restore HP | Restore HP |
| Ply *(TBD)* | Restore a percentage of HP | Restore a percentage of HP |
| Wish *(TBD)* | Restore party HP | Restore party HP |
| Revive | Resurrect an ally | Resurrect an ally |
| Cure Poison | Remove poison | Remove poison |
| Restore *(TBD)* | Remove disabling conditions | Remove disabling conditions |

Items use the same pipeline. Antidote applies `cure:poison`, and Ether restores
EP. See `ITEM_SYSTEM.md`.

### Type III — field only
Move, Lift, Carry, Catch, Pound, Reveal, Mind Read, Force, Blaze, Burst, Grind,
Sand, Hover, Lash, Parch, Scoop, Cyclone, Tremor, Cloak, Teleport, Retreat and
Avoid. Growth's field expression also belongs here. Whirlwind and Frost are
Type I abilities and should not be confused with the field-only verbs.

The `overlap` field records the type: `context-shift` (Type I),
`same-function` (Type II), `field-only` (Type III) or `battle-only`.

---

## 7. Cross-loop matrix

| Functional category | Field | Battle | Overlap |
|---|---|---|---|
| Object manipulation | Yes | No | None |
| Terrain modification | Yes | Sometimes | Partial |
| Elemental interaction | Yes | Yes | Strong |
| Environmental discovery | Yes | No | None |
| NPC interaction | Yes | No | None |
| Traversal | Yes | No | None |
| Transportation | Yes | No | None |
| Encounter management | Yes | No | None |
| Single-target healing | Yes | Yes | Strong |
| Group healing | Yes | Yes | Strong |
| Status recovery | Yes | Yes | Strong |
| Resurrection | Yes | Yes | Strong |
| Offensive damage | No\* | Yes | Partial |
| Buffs and debuffs | No | Yes | None |
| Summoning | No | Yes | None |

\* The field expressions of elemental verbs are environmental. They don't damage
anything.

## 8. Interaction families

`families` tags describe the vocabulary. They are **not** mutually exclusive.
Whirlwind, for example, is both `destroy` and `offense`.

| Family | Meaning | Abilities |
|---|---|---|
| **Transform** | Change the state of something | Frost, Douse, Growth, Parch, Blaze |
| **Manipulate** | Change position or configuration | Move, Lift, Carry, Catch, Pound, Tremor |
| **Traverse** | Change movement possibilities | Sand, Hover, Lash, Retreat, Teleport |
| **Perceive** | Acquire hidden information | Reveal, Mind Read |
| **Destroy / interrupt** | Remove obstacles, interrupt processes | Burst, Grind, Cyclone, Whirlwind, Halt, Force |
| **Sustain** | Maintain the party | Cure, Ply, Wish, Revive, Restore, Cure Poison |

Combat-side tags: `offense`, `enhance`, `disrupt`, `summon`.

---

## 9. Architecture

```
src/systems/abilities/
├── AbilityTypes.ts        Types: AbilityDefinition, expressions, effects, families, overlap
├── AbilityCatalog.ts      ABILITY_TAXONOMY + ABILITY_DEFINITIONS (single data source)
├── StatusEffects.ts       CombatantStatus: stages, statuses, durations, labels
├── FieldInteractables.ts  INTERACTABLE_KINDS (state machines) + FieldInteractableSystem
├── AbilitySystem.ts       Learned set, EP, charges, battle math, field casting, timed effects
├── AbilityMenuCard.ts     System Menu ABILITIES card (Loop › Category › ability tree)
├── ChoicePicker.ts        One-row destination chooser (Teleport) with a `↩ Stay` slot
├── AbilityHUD.ts          EP/status chip, toasts, contextual hint
└── AbilityRuntime.ts      Composition root: wires systems, FieldServices, debug panel, window helpers
```

* **`AbilitySystem` is engine-agnostic.** In battle it receives a
  `BattleAbilityContext` from BattleSystem. In the field it talks to the world
  only through the `FieldServices` interface, which covers player position and
  facing, HP, modifiers, NPCs, concealment, the retreat point, sand detection,
  VFX and the destination picker.
* **`AbilityRuntime`** is the only file that knows about the concrete game
  systems: PlayerController, PlayerStatsSystem, NPCAISystem, BattleSystem,
  CollisionSystem, ClimbSystem and WaterSystem. `main.ts` constructs it once,
  after the inventory has been wired up.
* **Integration points:**
  * `BattleSystem.setAbilitySystem` and `setEncounterModifiers`.
  * `PlayerController.setAbilityModifiers`: speed, gravity, maximum fall speed,
    sink offset and opacity.
  * `NPCAISystem.setAwarenessMultiplier` and `sleepNPC`.
  * `InventoryDisplay.setItemEffectHook` and `setAbilitySource`. The latter
    receives `AbilityRuntime.createQuickAbilitySource()`, which feeds the
    context-dependent Abilities ring.
  * `MenuSystem.addCard(createAbilitiesMenuCard(...))`.
* **Persistence:** the learned set is saved in
  `localStorage['island-crisis.abilities.v1']`. `learnAllOnStart` is `true`
  during development.

### Resources
* **EP** (ability points). Default maximum is 30, regenerating at
  0.5 EP/s in the field. Ether items restore EP.
* **Elemental charges** (summons only). Maximum 4 per element, and a summon
  needs 3.

### Field target mode
Picking an ability in the field ring that aims at things (`field.target:
'interactable'`) opens **target mode** (`abilities/FieldTargetMode.ts`); it no
longer casts at the nearest object straight away.

- **Highlighting:** every candidate in range is listed (`AbilitySystem.fieldCandidates` → `FieldInteractableSystem.findCandidates`, best first). The cursor candidate gets a white ground ring, and each selected one gets an element-coloured ring. A chip row shows `label · distance`, `✦ CAST`, `↩ Back`.
- **Highlighter** (`abilities/FieldHighlighter.ts`): every candidate glows in the ability's element colour — an additive outline shell + inner rim (`src/shaders/highlight-*.glsl`) on child meshes that share the object's geometry (dead trees via `EnvironmentActables.meshesOf`, spawned pieces via `inst.visual`); objects without meshes (water spots) get a soft ground ring. Level / LOD materials are never touched; everything is removed when aiming ends. The locked target (= the cursor candidate) glows brighter and carries a `◇ name · distance` bracket.
- **Snap-lock:** turning the camera (mouse look, right stick, touch drag) locks the candidate nearest the camera's aim line from the player (within 40°, 7° hysteresis). `Q / E`, `LB / RB` and the mouse wheel snap to the previous / next candidate and the camera sweeps to frame it (`CameraManager.aimAt`; any look input cancels the sweep). Entering target mode frames the best candidate. `O / U / I / Z` are swallowed while aiming.
- **Controls:**
  - `A/D` / ◀ ▶ / stick / mouse hover move the cursor.
  - `K` / `A` / left click selects.
  - With only one target allowed, selecting casts at once. Otherwise, `K` on CAST casts on everything selected.
  - `L` / `B` / right click / `Esc` / `J` backs out to the Abilities ring, and nothing is spent.
- **Several targets:** up to `fieldMaxTargets` = min(3, EP ÷ cost). EP is paid per target that reacts (`castInField(id, targets)` / `AbilityRuntime.castFieldOn`).
- **Freeze:** the player is frozen while aiming. A battle, dialogue or pause cancels aiming.
- **Unaffected verbs:** self, area and NPC verbs (Mind Read, Cure…) cast directly as before.

**Environment actables** (`abilities/EnvironmentActables.ts`):

| Kind | What it is | States | Verbs |
|---|---|---|---|
| `bare-tree` | wraps each level `Tree_Bare.*` | intact → burning (6 s) → charred | Fire (`blaze`, `parch`, `burst`) burns it, `douse` puts it out, `growth` heals charred wood |
| `water-spot` | aim points on open water, spawned in front of the player while aiming a water-reactive verb; unused ones are removed when aiming ends | water → ice (25 s) → melting (2 s) → removed | `frost` freezes a block of ice; `blaze` / `parch` melt it early |

- **Burning trees:** the level mesh gets a darkened clone of its material, with every other uniform still shared (sway, lights, fog). `DistanceLODSystem.replaceOriginalMaterial` keeps the LOD tiers in step. A transient lantern light (`LocalLightSystem.addTransient`) glows while the tree burns. Burnt trees are saved (`env` participant).
- **Ice blocks:** each block is a walkable collider, 1.6 × 0.9 × 1.6 m, with its top 0.15 m above the water. You stand on it instead of swimming, and several blocks make a bridge. They are not saved.

### Field interactables
Each interactable kind is a small **state machine**. Each state has a mesh
builder and an optional collider. Each verb is a *reaction*, optionally limited
to certain states (`from`). Colliders are registered with CollisionSystem (and
with ClimbSystem when climbable), so a frozen puddle or a grown vine becomes real
ground the player can stand on or climb.

| Kind | States | Verbs |
|---|---|---|
| puddle | water / ice / dry | frost, parch, douse, blaze |
| fire | burning / out | douse, blaze |
| brambles | intact / burning / ash | (target of blaze) |
| sprout | sprout / vine | growth |
| cracked-wall | intact / rubble | burst |
| boulder | whole / dust | grind |
| heavy-stone | grounded / raised | lift |
| block | idle | move, force, tremor |
| crate | resting / carried | carry, move, tremor |
| pillar | raised / sunk | pound, force |
| item-orb | floating / taken | catch, whirlwind |
| pressure-plate | up / down | (triggered by blocks and crates) |
| switch | off / on | force, move |
| gate | closed / open | (opened by linked plates and switches) |
| shaky-tree | laden / shaken | tremor |
| leaf-pile | pile / scattered | whirlwind, cyclone |
| weeds | overgrown / cleared | cyclone, whirlwind |
| mover | moving / halted | halt |
| lash-anchor | bare / tied | lash |
| sand-patch / sand-gate | — | (Sand traversal) |
| teleport-pad | dormant / attuned | (Teleport destinations) |
| dig-spot | soft / dug | scoop |

Authoring example:

```ts
fieldInteractables.spawn({ kind: 'puddle', x: 12, z: -40 })
fieldInteractables.spawn({ kind: 'dig-spot', x: 14, z: -38, hidden: true, data: { item: 'ether', qty: 1 } })
fieldInteractables.spawn({ kind: 'gate', id: 'g1', x: 20, z: -40 })
fieldInteractables.spawn({ kind: 'pressure-plate', x: 18, z: -44, data: { opens: 'g1' } })
fieldInteractables.spawn({ kind: 'lash-anchor', id: 'a1', x: 0, z: -30, data: { link: 'a2' } })
fieldInteractables.spawn({ kind: 'weeds', x: 4, z: -32, data: { hides: 'secret-orb' } })
```

---

## 10. Controls

| Input | Field | Battle |
|---|---|---|
| `J` / gamepad `X` / 🎒 | Toggle the quick menu | Toggle the quick menu (or choose `ITM` / `ABL`) |
| Ring: `W` / `S` (▲ ▼) | Switch between the Items and Abilities rings | Same |
| Ring: `A` / `D` (◀ ▶) | Select a slot (`↩ Close` is last) | Same |
| Ring: `K` / `A` | Cast | Cast, then the target step for single-enemy abilities in a group |
| `I` / gamepad `Y` / ≡ | System Menu → **ABILITIES** card | Same |
| Chooser: ◀ ▶, `K` / `A` | Teleport destination, or `↩ Stay` | — |

The Abilities ring only shows abilities that make sense in the current loop:
field and shared verbs while exploring, combat and shared verbs in battle.
Abilities that can't be used are greyed out, with the reason shown. The system
Menu **ABILITIES** card is a read-only browser of the whole hierarchy
(Loop › Category › ability). Its detail box shows **both** of a verb's
expressions (⚔ Battle / 🧭 Field), so the player learns the cross-loop
vocabulary. When the player faces an interactable, the HUD hints at it, for
example `Puddle: ❄️ Frost → freeze into a pillar`.

While the player is swimming, only Sustain abilities, Reveal and Retreat can be
used.

---

## 11. Debug & console

The debug editor has an **Abilities ✨** panel (right edge) with three sections:

* **Resources & Rules**: the config sliders, EP, charges and beach (sand)
  settings, plus print config.
* **Catalog**: pick an ability, rename it, cast, learn, forget, learn all, reset,
  print state and print the catalog.
* **Field Interactables**: spawn or clear the test course, set the retreat
  point, print the specs.

Console:

```js
listAbilities()                 // table of every ability with path, overlap and cost
castAbility('frost')            // casts in battle when a battle is active, otherwise in the field
spawnAbilityTestCourse()        // spawns a course with one puzzle per verb in front of the player
clearAbilityTestCourse()
abilities.printState()
fieldInteractables.all()
```

---

## 12. Extending

**New ability.** Add a definition to `ABILITY_DEFINITIONS`, or call
`abilities.registerDefinition(def)` at runtime:

```ts
{
  id: 'tide', name: 'Tide', nameStatus: 'placeholder', icon: '🌊', element: 'water',
  path: ['shared', 'elemental'], alsoListedUnder: [['field', 'terrain']],
  families: ['transform', 'offense'], overlap: 'context-shift', cost: 5,
  description: 'Commands the water level.',
  battle: { target: 'all-enemies', effects: [{ kind: 'damage', power: 9, element: 'water' }], summary: 'Water damage to all.' },
  field:  { target: 'interactable', range: 8, summary: 'Raise or lower a pool.' },
}
```

* Field expressions with `target: 'interactable'` work automatically. They
  dispatch to whatever interactable kind declares a reaction for the verb id.
* Self or area field effects (timed buffs, transport) need a `case` in
  `AbilitySystem.castInField`.

**New interactable kind.** Add an entry to `INTERACTABLE_KINDS` with `label`,
`initial`, `states` (with `build` and an optional `collider`) and `reactions`
keyed by verb id. Existing verbs pick up the new puzzle with no changes to the
ability code. This is the core benefit of the vocabulary design.

---

## Cast choreography & VFX

Source: `src/systems/vfx/`, shaders in `src/shaders/vfx/`.

Raw GLSL `ShaderMaterial`s (the renderer is `WebGLRenderer`; TSL would need a
`WebGPURenderer` migration). All archetypes are additive and share the uniforms
`uTime`, `uProgress` (0→1 over life), `uIntensity`, `uColor`, `uColor2`.
`vfx-common.glsl` (noise/fbm/envelope helpers) is prepended to every fragment.

| Archetype | Geometry | Used for |
|---|---|---|
| `chargeAura` | open cylinder, rising streaks | "concentrating" before release |
| `projectile` | camera-facing orb + trail on an arc | single-target spells, ranged weapon tracer |
| `impactBurst` | expanding fresnel shell + flash | hits |
| `areaRing` | ground shockwave decal | multi-target / area verbs |
| `healSparkle` | spiralling point particles | healing, items, self buffs |
| `beam` | stretched energy cylinder | drain, halt, sleep, mind-read |
| `targetMarker` | persistent dashed ground ring | selected battle enemy |

### Layered spell effects (magic types and levels)

Elemental attack spells don't use the archetypes above directly. Each magic type
is a list of timed layers in `src/systems/vfx/spells/<type>.ts`. Every layer names
the lowest level that has it, and level N plays all layers up to N, so **each
level is the previous one plus its own additions**.

| Type | Level 1 | Level 2 adds | Level 3 adds | Abilities (level) |
|---|---|---|---|---|
| `fire` | flamethrower | circling flames, an implosion | two bigger implosions | fire 1, flare 2, supernova 3 |
| `thunder` | one bolt | closing arcs, a strike | two bigger strikes | spark 1, plasma 2 |
| `wind` | slicing gusts | closing funnel, a collapse | two bigger collapses | whirlwind 1 |
| `frost` | ground frost, small crystals | closing ice ring | encased, then shattered | frost 1, ice 1, ice-2 2 |
| `tremor` | cracked, jolting slabs | wider ring of slabs, rougher | widest, roughest ring | tremor 1, quake 1, quake-2 2 |
| `growth` | vines | thick spiked stems | trunk and spiked vines | growth 1 |

* `ABILITY_SPELLS` (`AbilityVFXTable.ts`) maps an ability to a type and level.
  Levels without an ability can only be previewed.
* `hitAt` is the final hit: damage or the field reaction resolves there, once.
  Earlier implosions and strikes are visual only.
* `SpellKit.ts` holds the building blocks (flame, bolt, funnel, blade, decal,
  slabs, ice, vines). Slabs, ice and vines are solid and use the scene lighting
  chunk; they don't cast shadows. Slabs sit on top of the terrain.
* `VFXSystem.warmUpSpells()` compiles the shaders at load, and one finished
  material per shader is kept so that three.js doesn't drop the program.
* `skip()` removes a running spell effect and shows a small burst instead.
* Preview: Abilities ✨ → Cast & VFX → Spell effects, or `previewSpell('fire', 3)`
  in the console.

To add a level or a type: add layers (and `hitAt` / `endAt`) to its file, register
new types in `SPELL_EFFECTS`, then map an ability in `ABILITY_SPELLS`.

`AbilityVFXTable` derives a recipe (delivery + impact + element colours) for
every ability from its battle/field expression; `OVERRIDES` give signature
looks to individual verbs.

`AbilityCastPresenter` is the one choreography for both loops — the caster
stays in place:

```
spell_enter + chargeAura → spell_idle → spell_shoot (release VFX) → impact (resolve) → spell_exit → idle
```

* **Battle:** non-physical abilities use it, then the enemy acts immediately.
  Physical abilities (`damage` with `physical: true`) dash to the target like
  ATK. A ranged weapon makes ATK use `presentShot` (pistol_aim → pistol_shoot).
  Items use `presentItemUse` (interact + sparkles; the item is consumed at the
  "use" beat).
* **Field:** `AbilityRuntime.castFieldPresented` previews the target
  (`AbilitySystem.previewFieldTarget`), faces it, locks movement, plays the same
  cast, and calls `castInField()` at the impact beat. Casts that would fail
  resolve immediately so the failure toast shows at once.

Beats run on the game-loop clock (pause freezes them). `skip()` fires every
remaining beat (battle rapid-tap skip) so damage is never lost. Timings,
VFX intensity, battle death hold and a "Preview at nearest NPC" button are in
the debug editor: Abilities ✨ → Cast & VFX.
