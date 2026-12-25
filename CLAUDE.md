# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev        # Vite dev server at http://localhost:5173/ (GLSL hot-reloads)
npm run build      # tsc type-check, then vite build to dist/ (.blend files stripped from output)
npm run preview    # serve dist/
npm run deploy     # gh-pages -d ./dist (also deployed via Vercel; see .vercelignore)
npx tsc --noEmit   # type-check only — the closest thing to a lint/test step
```

There is no test runner or linter. `test-collision.html` and `test-player-speed.html` are standalone manual browser test pages. Verification is done by running the game: `#debug` in the URL (or F2 / Ctrl+D) opens the debug editor, and `help()` in the browser console lists the console commands registered by `src/systems/ConsoleCommands.ts`.

## Architecture

Island Crisis is a Three.js + TypeScript action/RPG game. The cel-shaded characters use custom GLSL. Assets are authored in Blender and exported as GLB.

**Boot flow:** `index.html` loads `src/titlescreen.ts`, not `main.ts`. The title screen dynamic-imports `./main` and calls `initializeGame()`, then toggles gameplay input with `setGameplayInputEnabled()`.

**`src/main.ts` (~4k lines)** is the composition root. It contains the `IntegratedThreeJSApp` class, which constructs and wires every system, plus several inline classes (`ShaderLoader`, `OceanLODSystem`, `LandSystem`) and the render loop. Systems receive their dependencies through constructor arguments; there is no DI container or ECS. Adding a system means instantiating it in `IntegratedThreeJSApp` and calling its `update()` from the loop.

**`src/systems/`** holds one class per concern. The key relationships:
- **World loading:** `ObjectLoader.loadLevelModel` loads `public/models/environments/level_01.glb` (the runtime level; `grid_01.glb` is only referenced by `config/levels/test-level.json`). It classifies `COL_*` collision meshes and bakes them into a `HeightmapCollider`, which is registered with `CollisionSystem`. A heightmap stores one height per XZ cell, which is the root cause of the wall-climbing and tower-floor collision bugs. Read `docs/ARCHITECTURE_REVIEW.md` and `docs/ENVIRONMENT_COLLISION_PLAN.md` before touching collision.
- **Player:** `PlayerController` handles physics, wall blocking, swim and climb (with `ClimbSystem`). `CharacterAnimationSystem` and `AnimationStateMachine` drive the Quaternius UAL clips registered in `config/animation-sets.json`. Characters must use the 65-bone UAL skeleton; `scripts/blender/characters/*.py` are Blender scripts that re-rig to it.
- **Modes:** `CameraManager` switches between thirdperson, dialogue and battle (freeview is debug-only). Inside thirdperson, `camera/CameraRigSystem` decides indoors / outdoors from the zones in `config/camera-rigs.json`: outdoors keeps the free field orbit, indoors gets a directed rig that look input only nudges. Every new interior needs zones there (`docs/CAMERA_RIGS.md`). `BattleSystem` + `BattleCameraController` + `BattleAnimSync` + `BattleActionConfig` run turn-based battles (`docs/BATTLE_CAMERA.md`). `DialogueSystem`, `NPCSystem` and `NPCAISystem` handle NPCs. `PauseManager` gates updates.
- **Input:** `InputSystem` maps keyboard, mouse, gamepad and touch onto semantic actions. The player runs by default (hold Shift / L3 to walk). Mouse / trackpad look is on from the start; Esc turns it off and a click turns it back on. Left click = K and right click (two-finger / Ctrl+click) = L (`main.ts onCanvasMouseDown`). Keyboard X / Z mirror J / I (Quick / Deep Menu, battle Auto menu). There is one universal confirm (K / gamepad A), no cancel button outside battle (every list ends with an opt-out slot; in battle L / B steps back one layer), a menu closes with the same control that opened it, and menus show no control-legend hint text. J (Quick Menu) and I (Deep Menu) are field-only; battle uses the ITM/ABL icons, with contents from `LoadoutConfig`. In battle J opens the Auto menu (Replay / Auto-Act / Set-Actions / Macros, looping until L / B), and I does nothing. J I K L mirror the gamepad's X Y A B, O / U (field leader) mirror RB / LB, and T (party skit, `party/PartySkits`) mirrors Select. There is no auto-jump: `JumpSpotSystem` shows a JUMP word only at the spots in `src/config/jump-spots.json`, and confirm or a tap jumps there. Keep new UI consistent with `docs/INPUT_CONTROL_ARCHITECTURE.md`.
- **Party and turns:** `party/PartyRoster` holds the recruitable allies (Ember / Vesper / Sol, quest dialogues in `main.ts refreshRecruitDialogue`), who trail the player via `NPCAISystem` 'party-follow'. Battles are party-vs-party: a speed-ordered command phase per member, then speed-ordered execution, then the enemy side (`BattleSystem` round engine, stats in `party/CombatStats`). Macros (`party/MacroConfig`, Deep Menu MACRO card) fill a whole round; AUTO repeats one. In the field `party/LeaderSwap` cycles the leader (O / U, RB / LB, touch chip): the player body re-tints to the leader and the AbilitySystem field caster becomes that ally, whose `fieldAbilities` are exclusive verbs used by the trials in `config/party-trials.json`. The Deep Menu PARTY card (`party/PartyMenuCard` + `PartyTurntable`) shows each member. See `docs/PARTY_AND_TURNS.md`.
- **Saving:** classic save points. `save/SaveSystem` gathers registered participants (items, abilities, flags, progress, moon, party, field trials, keeper, player, time; registered in `main.ts registerSaveParticipants`) into 5 localStorage slots (`save/SaveSlots`). Progress is kept only when recorded at the white Keeper (`save/SavePointSystem` places it per `config/save-points.json`; `save/KeeperEffects` drives the `hologram` object as its halo). `initializeGame(isNewGame, …, slot)` → `applyBoot` resets (START) or loads (CONTINUE) after NPC init. `save/SlotPicker` is the shared title / in-game slot list. See `docs/SAVE_SYSTEM.md`.
- **Items and abilities:** `ItemSystem`, `ItemPickupSystem`, `SpawnSystem`, `LootTable` and `PotionScatterSystem` are driven by JSON in `src/config/` (loot-tables, spawns) (`docs/ITEM_SYSTEM.md`). `src/systems/abilities/` is a cross-loop verb system: one ability can have Combat, Field or Shared effects. Field casts go through `FieldTargetMode` (choose targets, several at once), and `EnvironmentActables` makes level dead trees and water actable (`docs/ABILITY_SYSTEM.md`).
- **Audio:** `SoundSystem` (Tone.js) plays the area music, synthesized SFX and jingles, and one battle loop per moon phase from `public/music/moonbattle-loops/` (`.ogg`, plus an `.m4a` fallback for browsers without Ogg Opus). `MoonCycle` advances the phase every 48 footsteps (reported by `PlayerController.setStepListener`), and `MoonPhaseHUD` draws the top-center moon icon.
- **Lighting:** the retro pass (`RetroPostProcessingSystem`) applies exposure, ACES and sRGB itself, because the scene renders linear into its target.
  - The sun shadow frustum follows the player (`main.ts updateShadowFollow`).
  - `GodRaySystem` raymarches the sun shadow map at ¼ res to draw shafts through windows and canopy.
  - `LocalLightSystem` pools 4 PointLights over the `LIGHT_*` lantern anchors exported from Blender.
  - `SceneLighting` holds the uniforms shared by the custom shaders: hemisphere ambient and lantern slots.
  - See `docs/LIGHTING.md`.
- **Debug tooling:** `DebugGUIManager`, `ParameterManager`, `ParameterGUI` and `ParameterIntegration` make up the live debug editor (`docs/DEBUG_EDITOR.md`). Tunable parameters are declared in `ParameterManager` and applied in `ParameterIntegration`, so a new tunable needs both.

**Shaders:** raw GLSL `ShaderMaterial`s live in `src/shaders/` and are imported as strings via `vite-plugin-glsl` in `src/shaderImports.ts`. Shared lighting/shadow code lives in `src/shaders/common/`. `shaderImports.ts` splices it in by string-replacing an `#include ./common/lighting-*.glsl` line, so a shader that uses common lighting must contain that include line and be wired up in `shaderImports.ts`.

**Assets and config:** GLBs live under `public/models/` (characters, environments, animations, items). Item models (`items/<id>.glb`, loaded by `ItemModels.ts`) are generated by `scripts/blender/items/build_items.py`; `public/models/materials/materials.json` (`MaterialRegistry.ts`) maps Blender material names to the level shaders and the shared `item_*` palette. Art direction: no baked light (day/night is dynamic); the `asset-pipeline` agent (`.claude/agents/asset-pipeline.md`) owns this pipeline. `.blend` sources are gitignored and stripped from builds. Blender Python scripts live in `scripts/blender/`, which mirrors `public/models/` (never put them in `public/`, which ships as-is). `scripts/blender/run.py` runs them in a live Blender via the MCP addon socket on port 9876 (`scripts/blender/README.md`).

## Documentation

`INSTRUCTIONS.md` is the full pipeline reference (controls, Blender ↔ Three.js workflow, animation state machine, console commands). `docs/` has per-system design docs, and `.github/prompts/` has past refactor plans. Update the relevant doc when changing a system's behavior or controls.
