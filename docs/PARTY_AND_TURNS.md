# Party, recruitment and party-vs-party turns

## Recruitable allies

The Player is always the first party member. Up to three allies join through
dialogue quests, then trail the player and fight in every battle.

| Ally | Colour / class | Where | Asks for | Role | HP / EP | ATK / DEF / SPD | Battle abilities |
|---|---|---|---|---|---|---|---|
| **Ember** | orange | east (~34, 10) | **an item**: an Iron Sword, or 3 Wood Planks | Bruiser, melee | 40 / 16 | 8 / 4 / 3 | Thorn Strike, Spire, Guard |
| **Vesper** | purple | west (~−34, 24) | **money**: 30 gold coins | Healer | 26 / 40 | 3 / 2 / 6 | Cure, Wish, Revive, Sleep |
| **Sol** | yellow | south (~−6, −40) | **a task**: defeat 3 red watchers, then return | Scout, ranged | 28 / 24 | 5 / 2 / 10 | Whirlwind, Frost, Halt |

Each ally spawns at a hand-picked spot and snaps to the nearest dry ground
(`main.ts` `RECRUIT_SPOTS` and `findDryGround`).

**Dialogue:** `main.ts` `refreshRecruitDialogue()` rebuilds an ally's tree every
time their state changes.
- The give-item and pay choices only appear when you have what the ally wants.
- Sol's task uses `GameFlags` quest stages: `sol_task` (0 = not taken, 1 = taken, 2 = done) and `sol_kills`.
- Once an ally is recruited, talking to them offers **Wait here** or **Come with me**.

**Gold:** victories pay 3–6 coins per enemy, and `forest_common` loot can drop
coins too.

**Following:** `NPCAISystem` `'party-follow'` behaviour.
- **Path:** each ally walks a breadcrumb trail of the player's recent path, 1.7 m, 2.9 m and 3.9 m behind (slots 0–2), with a small sideways spread.
- **Speed:** allies speed up to keep pace with walking, running or sprinting, and run when they move fast.
- **Catching up:** an ally that falls more than 22 m behind, or more than 4 m above or below the player, teleports back into its slot.
- **Talking:** a follower only offers TALK when you turn to face it at close range.
- **Recruitable classes** never join clusters, never flee, and can't be fought.

**State:** `PartyRoster` saves the recruited list and each ally's HP, EP and
following status in localStorage (`island-crisis.party_v1`).
- While exploring, allies regain EP, and a little HP, with every footstep.
- Field potions only heal the Player.

## Turn flow

```
battle start ──► initiative: avg(party SPD) + d6 (+3 if you started it)
                      vs avg(enemy SPD) + d6 (+3 if they ambushed you)
                 "FIRST STRIKE" / "AMBUSH!"

round:  [party side, enemy side]   (enemy side first after an ambush)

  party side
    command phase  – each living member, fastest first:
                     action ─► (ring) ─► target
                     L / B = back one layer … back to the previous member
                     J / X / MCR = run a macro for everyone left
    execute        – all queued commands, fastest first, each fully animated
                     (misses swing and the target sidesteps; dead targets are retargeted)

  enemy side       – every living enemy, fastest first, attacks a party member
                     (wounded members are picked more often)

  end of round     – poison ticks and status durations
```

- **Hit chance:** 90 % plus 2 % for each point of SPD the attacker has over the defender, clamped to 60–98 %.
- **Basic damage:** `max(1, ATK + d5 − ⌊DEF/2⌋)`. The Player's weapon adds to ATK, and attack/defence stages scale it.
- **Abilities** always hit. They use the existing ability formulas and are paid from the caster's own EP; the Player uses the shared pool.
- **Guard** halves the damage that member takes until their next action.
- **Escape** (Player only): 50 % plus 5 % for each point the party's average SPD is above the enemy's, from 50 % up to 100 %.
- **Talk** (Player only): a 30 % chance to end the fight peacefully.
- **Fallen members** skip their turns until revived, by a Phoenix Down or by Revive.
  - After a **victory**, every fallen ally gets back up with 1 HP.
  - After an **escape**, fallen allies stay down until revived.
  - The Player is never left at 0 HP in the field.
- **Defeat:** when every party member has fallen, the battle is lost. The game shows Game Over and returns to the title screen.

The values above are in `src/systems/party/CombatStats.ts`, as `ENEMY_STATS` and
`TURN_TUNING`.

## Macros and AUTO

A macro is one round of commands for the whole party. It's stored in
`party/MacroConfig.ts` (localStorage `island-crisis.macros_v1`) and has 4 slots.
Each slot lists an entry per member: `{ kind, ref, target }`.

**What each member can do:**
- `kind`: attack, ability, item or guard.
- `target` rule: Focus, Weakest foe, Toughest foe, Weakest ally or Self.

**Editing:** use the Deep Menu **MACRO** card.
- MACRO 1–4 picks the slot and NAME picks a name.
- Each member has three rows: DO, WITH and TARGET.
- A WITH row shows a warning when the ability costs more EP than that member can hold.

**In battle:**
- `J` / `X` / `MCR` opens the macro picker. The chosen macro fills the commands of every member who hasn't chosen yet, then the round runs.
- An entry that can't be used right now falls back to ATK on the focused enemy. That covers missing EP, an item that's gone, or a target that doesn't fit.
- `I` / `Y` / the `AUTO` badge toggles AUTO, which runs the last macro at the start of every party command phase.
- `L` / `B` turns AUTO off.

## Code map

| Piece | File |
|---|---|
| Ally definitions, roster, persistence | `src/systems/party/PartyRoster.ts` |
| Stats, hit, damage, initiative | `src/systems/party/CombatStats.ts` |
| Macros, MACRO card | `src/systems/party/MacroConfig.ts`, `MacroMenuCard.ts` |
| Round engine, actions, staging, party panel | `src/systems/BattleSystem.ts` (round engine and action sections) |
| Per-caster EP / targets | `AbilitySystem.castInBattle(id, ctx, casterId)`, `checkUsable(id, ctx, casterId)` |
| Ally ring | `InventoryDisplay.open(..., { anchor, abilityEntries, epLabel })` |
| Following | `NPCAISystem.setPartyMember` / `regroupParty` / `setPartyFrozen` |
| Recruit spawns and quests | `main.ts` `spawnRecruits`, `refreshRecruitDialogue` |

**Console:** `party()`, `recruit('ember' | 'vesper' | 'sol')`, `partyReset()`,
`partyHeal()` and `gold(n)`.
