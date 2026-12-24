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

## Field leader (body swap)

With at least one ally travelling, you can hand the lead to any standing,
following member:

| Keyboard | Gamepad | Touch |
|---|---|---|
| `O` next · `U` previous | `RB` next · `LB` previous | tap the leader chip `● NAME ⇄` beside the moon icon |

You can also pick **LEAD** on the Deep Menu PARTY card. Swapping works only
while exploring: not in battle, dialogue or menus, and not while swimming or
casting.

**What changes:** `party/LeaderSwap.ts` handles it.
- **Your body** (the PlayerController mesh) is re-tinted to the leader's colour (`NPCSystem.applyBodyLook`).
- **The leader's own NPC body** takes the Player's look and keeps walking in its trail slot, so it reads as you stepping back into the line.
- **Talking to that body** offers "Take the lead back".
- **Field abilities:** the AbilitySystem field caster becomes the leader (`setFieldLeader`). The Quick Menu ABL ring shows **that member's field kit** and their EP, and casts are paid from their EP.
- **Battles:** everyone shows as themselves, because the round engine is member-based. The swap resumes after the fight.
- **Losing the lead:** a leader who falls or is told to wait hands the lead back to the Player.

**Field kits** (`ALLY_DEFS[...].fieldAbilities`). Each ally's verbs are
**exclusive**: the Player's ring hides them, and casting one says "Only Ember
can do that."

| Member | Field kit | Role in puzzles |
|---|---|---|
| You | your learned field abilities, minus the allies' verbs | generalist: carry, move, catch, scoop, frost… |
| Ember | Grind (boulders), Burst (cracked walls), Pound (pillars), Lift | strength: break and raise |
| Vesper | Growth (sprout → climbable vine), Reveal (hidden things), Douse (fire), Mind Read | nature and insight |
| Sol | Force (strike a distant switch), Lash (rope between anchors), Hover (glide), Whirlwind (leaves, distant items) | reach and mobility |

**Party trials** (`src/config/party-trials.json`) are spawned with
`FieldInteractableSystem.spawnMany`. Each piece snaps to ground, and the state
of every piece is kept in save slots.

| Trial | Where | Needs |
|---|---|---|
| Ember: the sealed cache | east (~26, 16) | **Burst** the cracked wall to uncover an Ether orb; **Grind** the boulder to uncover a 10-gold dig spot |
| Vesper: the hidden grove | west (~−26, 28) | **Douse** the fire to uncover a 6-gold dig spot; **Reveal** a hidden Phoenix Down; **Growth** on the sprout |
| Sol: the far switch | south (~−12, −32) | **Force** the distant switch to open the gate to the potions; **Whirlwind** the leaves to uncover 8 gold |

Burst, Grind and Douse now uncover whatever a piece `hides`, the same way leaf
piles do. When you stand near something only another member can affect, a
hint suggests the swap, for example "Ember could blow apart (Burst) — O / RB /
⇄ to switch."

## Deep Menu PARTY card

The card is `party/PartyMenuCard.ts` (second card) and shows one member at a
time.

**Model:** a live 3D **turntable** (`party/PartyTurntable.ts`) in its own small
WebGL canvas. It renders only while the card is on screen and is disposed when
the menu closes. It auto-spins; you can drag it, use `Q` / `E`, or the gamepad
right stick.

**Rows:**
- **MEMBER** cycles through the party with confirm. Tapping a member chip jumps straight to them.
- **LEAD** makes that member the field leader.
- **TRAVEL** (allies only) toggles following or waiting.

**Details:** HP / EP bars, ATK / DEF / SPD, role, battle abilities and the
field kit, each with its EP cost and a one-line summary.

**Wide Deep Menu** (laptop / monitor): the card's small turntable is hidden and
the menu's centre stage shows the member instead (`MenuCard.stageSubject`). It
shows the viewed member while the PARTY card is focused, otherwise the leader.

## Party skits ("where to next?")

Gamepad `Select`, keyboard `T` or the `💬` chip (left of the moon icon) plays a
short party conversation about the next objective. The same control skips it.
It works only in the free field.

- **Content:** `src/config/party-skits.json`. The **first** skit whose `when`
  matches plays. Conditions (all must hold):
  - `recruited` / `notRecruited` / `following` (ally ids);
  - `trialDone` / `trialNotDone` (a trial is done when its `trial-<ally>-orb` is taken);
  - `quest` (exact stage) / `questAtLeast`;
  - `flag` / `notFlag` (GameFlags).
- **Speakers:** each line's `speaker` is `player` or an ally id. Lines from
  allies who are not travelling with you (or are more than 22 m away) are
  dropped, so the same skit works with any party. Tokens: `{kills}`, `{need}`,
  `{leader}`.
- **Playback:** `PartySkits` builds a chained dialogue tree and runs it with
  `DialogueManager.startSkit`. The world freezes like any dialogue, allies stop
  and face the player, the player faces them, and the dialogue camera (with
  occlusion) moves to each speaker. Unlike regular dialogue, the player stays
  visible.
- **Heard skits** set the GameFlag `skit:<id>`. The chip shows a dot while the
  skit that would play is unheard.
- **Console:** `skitNow()` names the skit that would play now.
- The lines in the file are **drafts**; rewrite them freely.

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
                     X / J / AUT = Auto menu (Replay · Auto-Act · Set-Actions · Macros)
    execute        – all queued commands, fastest first, each fully animated
                     (a miss swings, the target sidesteps, and the side's next
                     2 actions this round are lost; dead targets are retargeted)

  enemy side       – every living enemy, fastest first, attacks a party member
                     (wounded members are picked more often; enemy misses cost
                     the enemy side 2 actions the same way)

  end of round     – poison ticks and status durations
```

- **Hit chance:** 90 % plus 2 % for each point of SPD the attacker has over the defender, clamped to 60–98 %.
- **A miss costs turns:** when a basic attack misses, that side's next `TURN_TUNING.missTurnPenalty` (2) actions this round are skipped. A banner shows `MISS — −2 TURNS` and each skipped actor shows `⏭ TURN LOST`. With 4 members, a miss by the fastest skips the 2nd and 3rd; the 4th still acts. It never carries into the next round or the other side. Abilities don't trigger it.
- **Hit feedback:**
  - Strikes apply when the swing connects: about 45 % into the attack clip (0.18–0.45 s, `impactDelay`). The number, the hit reaction and the rumble all land then.
  - Numbers are red `-N` for HP lost and green `+N` for HP gained, with a quick pop.
  - A miss shows MISS while the target sidesteps (a 0.5 s slide to the side with a lean and a little hop, then back).
  - A connected gamepad rumbles whenever a party member loses HP (`src/systems/Haptics.ts`), stronger for the Player and longest on a KO.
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

## Auto menu: Replay, Auto-Act, Set-Actions and Macros

There is one **Auto** command in battle: `J` / gamepad `X` / the `AUT` icon (🔁). It opens a
chip row:

| Entry | What repeats every round |
|---|---|
| ⟲ **Replay** | The party's last round chosen by hand. Everyone acts as before. It's kept in localStorage (`island-crisis.replay_v1`), so it carries across battles. With nothing recorded yet, it falls back to Auto-Act. |
| ✦ **Auto-Act** | Each member decides for itself: revive a fallen ally, else heal an ally below 35% HP, else the strongest usable damaging ability on the weakest enemy, else ATK. |
| ✎ **Set-Actions** | Pick every member's command once with the normal command bar. That round runs right away, and so does every round after it. Back on the first member leaves Set-Actions. |
| 🎛 **Macros** | Opens a nested row with the 4 Deep Menu macros. The chosen macro repeats. |

**While a mode loops:**
- The status line pulses `🔁 AUTO · <mode>`, and the command bar is hidden.
- `L` / `B` / right click stops it. A round that's already resolving still finishes, and the next command phase is manual.
- AUTO always ends with the battle.
- Commands are rebuilt every round from rules, using the same fallback as macros: an entry that can't be used (not enough EP, the item is gone, no one fallen) becomes ATK on the focused enemy.
- Replay and Set-Actions store an ally they healed as `targetMember`, and they reuse that target while the ally can still take it.

**Macros** (`party/MacroConfig.ts`, localStorage `island-crisis.macros_v1`):
- There are 4 slots, each with one entry per member: `{ kind, ref, target }`.
- `kind` is attack, ability, item or guard.
- `target` is one of Focus, Weakest foe, Toughest foe, Weakest ally or Self.

You edit them in the Deep Menu **MACRO** card:
- MACRO 1–4 picks the slot, and NAME picks a name.
- Each member has a DO, a WITH and a TARGET row.
- WITH warns when the ability costs more EP than that member can hold.

## Code map

| Piece | File |
|---|---|
| Ally definitions, roster, persistence | `src/systems/party/PartyRoster.ts` |
| Stats, hit, damage, initiative | `src/systems/party/CombatStats.ts` |
| Macros, Replay plan, MACRO card | `src/systems/party/MacroConfig.ts`, `MacroMenuCard.ts` |
| Auto menu and loop (`AutoMode`, `autoActCommand`, `planFromCommands`) | `src/systems/BattleSystem.ts` (Auto menu section) |
| Round engine, actions, staging, party panel | `src/systems/BattleSystem.ts` (round engine and action sections) |
| Per-caster EP / targets | `AbilitySystem.castInBattle(id, ctx, casterId)`, `checkUsable(id, ctx, casterId)` |
| Ally ring | `InventoryDisplay.open(..., { anchor, abilityEntries, epLabel })` |
| Following | `NPCAISystem.setPartyMember` / `regroupParty` / `setPartyFrozen` |
| Recruit spawns and quests | `main.ts` `spawnRecruits`, `refreshRecruitDialogue` |
| Field leader, body swap, swap hint, leader chip | `src/systems/party/LeaderSwap.ts` |
| Leader-aware field casting | `AbilitySystem.setFieldLeader` / `setFieldExclusives` |
| PARTY card + turntable | `party/PartyMenuCard.ts`, `party/PartyTurntable.ts` |
| Party trials | `src/config/party-trials.json`, `main.ts spawnPartyTrials` |
| Party skits | `src/config/party-skits.json`, `party/PartySkits.ts`, `DialogueManager.startSkit` |

**Console:** `party()`, `recruit('ember' | 'vesper' | 'sol')`, `partyReset()`,
`partyHeal()`, `gold(n)` and `lead('ember' | 'vesper' | 'sol' | 'player')`.

**Saving:** the roster, each ally's HP / EP and the current leader are saved
in the 5 save slots. See `docs/SAVE_SYSTEM.md`.
