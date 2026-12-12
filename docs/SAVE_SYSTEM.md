# Save system: the Keeper, 5 slots, CONTINUE

Island Crisis uses **classic save points**. Progress is kept only when you
**record the journey** with the Keeper, a glowing white figure you can talk to
but never fight. There are **5 slots**.

| Where | What happens |
|---|---|
| Title **START** | A new journey. Every progress system is reset; the slots are left untouched. |
| Title **CONTINUE** (under START) | Opens the slot picker. Pick a recorded journey to load it. Greyed out while all slots are empty. |
| Keeper → **Record the journey** | Pick a slot. A used slot asks *Overwrite?* first. The hologram flashes and a toast confirms. |
| Keeper → **Remember a journey** | Pick a slot, confirm *Return to that memory?*, and the screen fades while the slot loads in place. |
| Keeper → **Let us rest** | The whole party is healed to full, fallen allies stand up, and EP is restored. |
| **Game Over** | Back to the title screen; CONTINUE resumes from your last record. |

## Slot picker controls

The same picker (`src/systems/save/SlotPicker.ts`) is used on the title screen
and in game. Each row shows the slot number, the Keeper location, level, the
party's colours (leader first), gold, playtime and the date.

| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Move | `W` / `S`, ↑ ↓ | ▲ ▼ / left stick | tap the slot |
| Confirm | `K`, `Enter`, `Space` | `A` | tap |
| Back | `L`, `Esc` | `B` | `↩ Back` row |

While the picker is open it swallows all keys (window capture phase), the
world is frozen and the gamepad / touch gameplay input stays neutral.

## What a slot holds

`SaveSystem` (`src/systems/save/SaveSystem.ts`) asks every registered
**participant** for a snapshot. Each participant has `capture()`, `restore()`
and `reset()` (new journey). They are registered in `main.ts
registerSaveParticipants()` and applied in this order:

| Key | Contents | New journey |
|---|---|---|
| `items` | inventory stacks and equipped slots (`ItemSystem.exportState`) | starter items |
| `abilities` | learned set, EP, element charges | starter kit, full EP |
| `flags` | GameFlags flags, quest stages (e.g. `sol_task`, `sol_kills`) | empty |
| `progress` | level and EXP (`BattleSystem.setProgress`) | level 1 |
| `moon` | moon phase, steps, rotation, eclipse bookkeeping | new moon |
| `party` | recruited allies, their HP / EP, following, **field leader** | nobody |
| `field` | state of the party-trial puzzles (`trial-*` interactables) | trials re-spawned |
| `env` | dead trees that were burnt (`env-Tree_Bare.*` ids) | every tree intact |
| `keeper` | Keeper anchors visited, current anchor | nearest unlocked anchor |
| `player` | position, facing, HP | the tower ground floor, by the spiral stair (`NEW_GAME_SPAWN`), full HP |
| `time` | playtime | 0 |

Missing keys (an older save) fall back to that participant's `reset()`. Not in
slots, on purpose: Loadout, macros, the battle Replay plan, battle-action
order, audio and debug settings. Those are preferences and stay global. Ice
blocks frozen on water are temporary and are never saved.

After any load or new journey, `main.ts` refreshes the ally and Keeper
dialogues, the party followers, the leader looks and the camera. Allies that
are not travelling with you return to the spot where they were found.

**Storage:** `localStorage["island-crisis.save.slot1..5"]` holds
`{ version, meta, data }`, and `island-crisis.save.last` holds the last slot
written. `SaveSlots.ts` reads them with no game imports, so the title screen
can list slots before `main.ts` loads. The per-system keys (`party_v1`,
`moon_v1`, `gameFlags_v1`, …) still exist as a session cache, but on boot
START or CONTINUE overwrites them, so the slots are the only source of truth.

**Boot path:** `titlescreen.ts` → `initializeGame(isNewGame, onProgress, slot)`
→ `app.init()` → `app.applyBoot()`. `applyBoot` waits for the NPC, battle,
item and ability systems (`npcReady`), then calls `saveSystem.load(slot)` or
`saveSystem.newGame()`.

## The Keeper

The Keeper is an NPC of class `white` (`NPCSystem`). It's in
`FRIENDLY_CLASSES`, so it never clusters, flees or fights, and `L` / `B` does
nothing near it. It isn't registered with `NPCAISystem`, so it never wanders.
`SavePointSystem` turns it to face you when you're within 6 m. It's still talkable: `NPCAISystem.getInteractableNPCs` accepts friendly NPCs that have no AI state, so the TALK prompt shows within normal talk range.

### Hologram effects (`objId: hologram`)

`save/KeeperEffects.ts` takes over the scene object `hologram` (the
icosahedron with `hologram-vertex/fragment.glsl` from
`ObjectLoader.loadHologramObject`):

- It removes the object's config animations and locks it in the editor.
- It hovers above the Keeper's head (scale 0.32), bobbing and spinning.
- Its `uTime` and `uAmplitude` are driven by KeeperEffects. The main loop's
  generic uniform drive skips `hologram` once the Keeper exists.

| State | Halo | Light / ring |
|---|---|---|
| Idle | `uAmplitude` 0.15 ± 0.05, slow spin | soft white point light, pulsing ground ring |
| Dialogue open | 0.35, faster spin | same |
| Record / Rest | spike to 0.9, scale pulse, fast spin | light and ring flare |
| Relocating | halo collapses, Keeper fades out, moves, fades back in | follows the fade |

The Keeper's body uses the NPC cel shader with a brighter boost and a strong
rim. A white point light and an additive ground ring complete the glow. If the
`hologram` object is missing, a wireframe stand-in is created.

### Where it appears

Anchors live in `src/config/save-points.json`:

```json
{ "id": "east-ridge", "label": "East Ridge", "x": 28, "z": 4, "unlock": { "recruited": "ember" } }
```

| Unlock rule | Meaning |
|---|---|
| `null` | available from the start |
| `{ "flag": "met_elder" }` | a GameFlags flag is set |
| `{ "quest": ["sol_task", 1] }` | a quest stage has been reached |
| `{ "recruited": "ember" }` | that ally joined |
| `{ "partySize": 4 }` | that many party members |
| `{ "level": 5 }` | the player's level |

Once a second, the Keeper picks the **unlocked anchor nearest the player**. It
only moves while out of view: more than 35 m away, or behind the camera, at
both the old and the new spot. So as you recruit allies and open quests, the
Keeper starts waiting for you in new places. Each spot snaps to dry ground.

| Anchor | Label | Unlocks when |
|---|---|---|
| `first-light` | First Light Clearing | always |
| `east-ridge` | East Ridge | Ember joined |
| `west-grove` | West Grove | Vesper joined |
| `south-ruins` | South Ruins | Sol's task accepted |
| `summit` | Heart of the Island | all three allies joined |

**Positioning tools** (browser console):

- `keeper()` lists the anchors with their unlocked / visited / current state.
- `keeperHere('id', 'Label')` moves or creates an anchor at your position,
  places the Keeper there, and prints and copies the JSON line for
  `save-points.json`.
- `keeperGo('id')` pins the Keeper to an anchor; `keeperGo(null)` returns it
  to automatic placement.
- `keeperJSON()` prints the whole config, including your edits.

Other console commands: `save(n)`, `load(n)` and `slots()`.

## Code map

| Piece | File |
|---|---|
| Participants, save / load / new game | `src/systems/save/SaveSystem.ts` |
| Raw slot storage, meta, formatting | `src/systems/save/SaveSlots.ts` |
| Slot list UI (title + in game) | `src/systems/save/SlotPicker.ts` |
| Keeper placement, anchors, authoring | `src/systems/save/SavePointSystem.ts` |
| Halo / light / ring / fades | `src/systems/save/KeeperEffects.ts` |
| Participants, Keeper dialogue, boot | `main.ts` `setupSaveAndParty`, `registerSaveParticipants`, `refreshKeeperDialogue`, `applyBoot` |
| Title CONTINUE | `src/systems/TitleScreen.ts` `handleContinue` |
