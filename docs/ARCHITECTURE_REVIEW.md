# Architecture Review — Inflexibility & Vulnerabilities

Scope: whole `src/` tree, focused on (1) environment collision with `level_01.glb`,
(2) dialogue / battle camera targeting, (3) structural rigidity, and (4) robustness
and security. Each item lists **problem → evidence → recommended change**, ordered
by priority. Line numbers are approximate (main.ts is edited frequently).

> Note: the environment model in use is `public/models/environments/level_01.glb`
> (`ObjectLoader.loadLevelModel`). `grid_01.glb` is only referenced by
> `config/levels/test-level.json` and is not loaded at runtime.

---

## 1. Environment collision (P0)

### 1.1 Root cause

`level_01.glb` ships one collision mesh, **`COL_Static`** (~30k verts, spans
x −37…194, y −0.2…57.7, z −115…50.6 before its node offset). It contains the
ground *and* the walls, trees, pavilion and the multi-floor tower (floors at
y≈9.5 / 21.8 / 33.9).

`ObjectLoader.loadLevelModel` classifies collision meshes by name and aspect
ratio. Because `COL_Static` is wide and flat overall, it is classified as
**ground** and baked into a `HeightmapCollider` at **64×64** resolution
(`HeightmapCollider.fromObject(group, 64)`), i.e. one sample every ~3.7 m.

A heightmap can only store *one height per XZ cell*, so:

| Geometry | What the heightmap stores | Result in game |
|---|---|---|
| Flat ground | correct | ✅ works |
| Wall / tree trunk / pillar | the top of the object, interpolated over 3.7 m | a steep ramp; the player is lifted onto roofs and canopies |
| Tree canopy | canopy top | the player walks on the treetops |
| Tower interior floors | only the highest roof | the lower floors are unreachable; the player ends up on the roof |
| Doorways / overhangs | the lintel or roof height | impossible to walk under |

Two code paths then **push the player up** to that height:

1. `CollisionSystem.checkCapsuleLandCollision` samples 7 capsule points,
   including 4 side points at ±radius. `checkPointCollision` lifts any point
   below `groundHeight + radius`, so a side point touching the ramp pops the
   whole capsule upward. **This was the main "climb walls" bug.**
2. `PlayerController.updatePhysics` snaps the feet to `groundHeight` whenever
   `distanceToGround ≤ groundCheckDistance`, which includes negative distances.

There is also an implicit floor: `getGroundHeightOptimized` starts at
`-2.0` (the ocean surface), so every query clamps to sea level and characters
walk on the water.

### 1.2 Mitigations shipped in this change

* `PlayerController.applyWallBlocking` probes the terrain `radius + 0.15` m ahead.
  A rise above `maxStepHeight` (0.7 m), or a slope above `maxWalkableSlope`
  (1.2 ≈ 50°), counts as a wall. The into-wall velocity is removed, so the
  player slides along the wall.
* `PlayerController.isSideStepUp` detects the side-point pop (a correction
  higher than the ground under the capsule centre allows). The controller then
  retries the move as a slide, and if that also fails it doesn't move
  horizontally. Players no longer climb walls or trees.
* `CollisionSystem.withoutOceanFloor()` and `getSeabedHeight()` drop the
  implicit −2 floor for swimmers.
* The tunables are exposed in **Debug Editor → Player → Wall Push**.

These are still **heightmap workarounds**. Multi-level interiors, overhangs and
walking under arches remain impossible until 1.3 is done.

### 1.3 Recommended architecture

> Superseded in detail by [`ENVIRONMENT_COLLISION_PLAN.md`](ENVIRONMENT_COLLISION_PLAN.md),
> which adds the building-block pipeline and a phased migration.

1. **Split collision meshes in Blender** by intent and adopt a naming contract:
   * `COL_Ground_*` → heightmap / walkable surfaces
   * `COL_Wall_*` → vertical blockers
   * `COL_Tree_*` → trunks as capsules or cylinders, not canopies
   * `COL_Stair_*` → walkable steps
   * `COL_Floor_*` → interior floors

   Validate the contract in the loader and fail loudly if a mesh doesn't match.
2. **Replace the heightmap with triangle collision for everything except the
   open terrain:** use [`three-mesh-bvh`](https://github.com/gkjohnson/three-mesh-bvh)
   (`MeshBVH` + `shapecast` capsule-vs-triangle, as in its *characterController*
   example). This gives correct walls, overhangs, multiple floors and slopes at
   about 0.05 ms per query for meshes of this size.
3. **Make ground queries multi-hit.** `getGroundHeight(x, z, feetY)` should
   return the highest surface **at or below `feetY + stepHeight`**, not the
   global top. This is the single change that makes tower floors reachable.
4. **Use the collision normal for walkability.** Compute
   `walkable = normal.y ≥ cos(maxSlope)` instead of aspect-ratio heuristics.
   Store the step height and slope on the character config (already started via
   `maxStepHeight` / `maxWalkableSlope`).
5. **Remove the magic `-2.0`.** Sea level should come from `WaterSystem`
   (`OCEAN_LEVEL` in `main.ts` is the current single source for meshes and the
   water volume). `CollisionSystem.oceanFloorY` should be injected, not
   hard-coded.
6. **One movement solver for player and NPCs.** NPCs currently use separate,
   simpler ground snapping, so they will diverge once the BVH lands.

---

## 2. Dialogue / battle camera targeting (P1)

### 2.1 Findings

* **FPS dialogue framing** (`CameraManager.enterDialogueMode`, ~L950–987) places
  the camera at a fixed `frontDist` (3.5 m) in front of the NPC, at `bodyCenter`
  height. It does **no occlusion test**, so an NPC walking between the camera
  and the subject blocks the shot.
* **NPC AI is frozen during dialogue** (`main.ts` update loop skips
  `npcAISystem.update()` when `inDialogue`), but **animation mixers keep
  running**. Root-motion clips, and NPCs whose AI was mid-step, can still drift
  into frame. NPCs spawned or relocated by other systems are not frozen.
* **Changing targets in crowds** (`DialogueSystem.handleClusterNavigate`,
  ~L708–752 → `CameraManager.updateDialogueTarget`, ~L1008–1027) **teleports**
  the camera in one frame, with no interpolation and no fade.
* **Same-model NPCs.** Framing depends only on position and rotation. Two
  identical models standing at similar angles produce nearly identical shots, so
  the switch is visually invisible. No selection highlight, ring or name tag
  appears on the new target.
* **Battle camera.** The tween and `cutTo()` behaviour is decided per call site
  (`BattleCameraController` ~L303–385), so switching targets can feel
  inconsistent.
* `updateDialogueTarget()` allocates a `Vector3` per call, and
  `CameraManager.dispose()` removes listeners with fresh `.bind(this)` closures,
  so **its listeners are never actually removed** (~L329–359 vs L1267–1271).

### 2.1a Status (December 2026)

* **Occlusion-aware placement (2.2 item 1) is done.** `CameraOcclusion` checks dialogue and battle shots against the level meshes and character capsules. It tries nearby angles, the mirrored side and a pull-in with a wider FOV, then hides any character in the way for that shot. It hides rather than dither-fades, and there is no shader change. See `docs/BATTLE_CAMERA.md` → Occlusion.
* **The NPC-to-NPC dialogue switch is no longer a teleport.** It is an eased sweep (`dialogueSweepDuration`).
* **Still open:**
  * the unified `ShotDirector` request API;
  * hard-freezing participants and making bystanders yield;
  * the minimum-visual-delta / 180° rules.
* **Wall-aware battle staging is done.** A fight that starts against a wall, slope or water is turned or shifted onto clear ground (`stageClusterBattlePositions` → `findClearLayout`). See `docs/BATTLE_CAMERA.md` → Occlusion → Re-staging.

### 2.2 Recommended design: `ShotDirector`

Introduce a small `ShotDirector` that sits between the dialogue and battle
systems and `CameraManager`:

```ts
interface ShotRequest {
  subject: Object3D            // NPC root
  partner?: Object3D           // player (for OTS / two-shot)
  framing: 'fps' | 'ots' | 'two-shot' | 'wide'
  transition: 'cut' | 'arc' | 'dolly' | 'auto'
}
```

1. **Occlusion-aware placement.** Each frame, spherecast or raycast from the
   camera to the subject's head and chest against *dynamic* actors (NPC
   capsules) and level BVH. If the shot is blocked:
   * try candidate positions on an arc around the subject
     (±15°, ±30°, raised 0.3 m), and choose the first clear one; else
   * **fade the occluder** (set `material.opacity` / dither on its shader for
     0.2 s) as a last resort, which is the standard JRPG approach.
2. **Hard-freeze the dialogue participants.** On dialogue start, request
   `NPCAISystem.hold(npcIds, reason)`: velocity 0, locomotion clip → idle and
   root motion disabled. Also make bystanders within ~4 m **yield**: they walk
   out of the camera-subject corridor, or at least don't path through it. In
   battle, use the same hold API.
3. **Readable target switches.**
   * Default to an **arc move** of 0.25–0.35 s (slerp around the midpoint of the
     old and new subject) instead of a cut. Use a cut only when the angle
     between shots is more than 120°, which avoids nauseating pans.
   * Enforce a **minimum visual delta**: if the new framing is within 10° and
     0.5 m of the old one (the same-model case), offset the shot to the other
     side (OTS left ↔ right) so the change is always perceptible.
   * Add an **identity cue** on the active speaker: a ground ring or rim-light
     pulse, plus the NPC's **name label** in the dialogue box header. This is the
     only reliable way to distinguish identical models.
4. **Stable "line of action" in crowds.** Keep the camera on the player's side of
   the player–subject axis (the 180° rule) across switches, so neighbouring
   targets don't flip screen direction.
5. **One transition API.** Battle and dialogue both call
   `ShotDirector.request()`, and the director owns the cut-versus-tween policy.

---

## 3. Structural inflexibility (P1–P2)

| # | Problem | Evidence | Recommendation |
|---|---|---|---|
| 3.1 | **`main.ts` is a god object (~4.1k lines).** It contains `OceanLODSystem`, `LandSystem`, defaults, wiring, scene setup, the update loop, input shortcuts and window globals. | `main.ts:140-760, 864-1420, 2550-2890, 3390-3520` | Move `OceanLODSystem` and `LandSystem` into `src/systems/`. Introduce a `GameContext` / service registry that is built once and passed to systems, and a `GameLoop` that iterates registered `update(dt)` systems in an explicit order. |
| 3.2 | **Setter-based late wiring** (`setCollisionSystem`, `setWaterSystem`, `setClimbSystem`, …). Easy to forget, and order-dependent. | `main.ts:1282-1391` | Use constructor injection through `GameContext`. For optional systems, use an `onReady` hook. |
| 3.3 | **Modal state is ad hoc.** `inDialogue`, `inBattle`, `inMenu` and pickup / inventory / pause guards are checked separately in many places. | `main.ts:2947-2973, 3475-3506` | Add a `ModalStack` (push/pop with a `blocksGameplay`, `blocksInput` and `pausesAI` policy). Systems would query `modal.top()` instead of private flags. |
| 3.4 | **Keyboard listeners are scattered.** About 10 independent `keydown` consumers (InputSystem, Dialogue, Battle, HUD, Inventory, Pickup, Player, Pause, Menu, Title and main). | see `INPUT_CONTROL_ARCHITECTURE.md` | Route every key through `InputSystem` as **actions** with priority-ordered consumers (modal top first). The debug editor already isolates itself by stopping propagation at `#debug-editor`. |
| 3.5 | **Config is spread across systems.** It is hard-coded in sources (`PLAYER_DEFAULTS`, camera constants), and also in `ConfigManager` and `ParameterManager`, which have overlapping persistence. | `main.ts:864-883`, `ConfigManager.ts:229-271`, `ParameterManager.ts:561-626` | Use one typed, schema-validated config store that loads JSON from `config/`. Debug-editor edits should write overrides to that store, and **Print config** output should be paste-able back into JSON. |
| 3.6 | **Sea level is duplicated** (meshes, collision floor, swim volume). | `main.ts` `OCEAN_LEVEL`, `CollisionSystem.oceanFloorY` | Make `WaterSystem` own it. CollisionSystem should read it from there. |
| 3.7 | **The FSM fell through to lower priorities** when the best transition targeted the current state. Held states (push, swim) would flicker. | `AnimationStateMachine.update` | **Fixed:** the highest-priority satisfied transition now wins, even when it targets the current state. |
| 3.8 | **Frame `deltaTime` is only clamped from above**, so it can be ≤ 0 on the first frame or after time-base changes. | `main.ts:3452` | `dt = clamp(dt, 0, 0.1)`, and use a single clock source (`THREE.Timer`). |
| 3.9 | **Legacy artefacts sit next to production sources.** | `CameraManager.ts.bak`, `test-collision.html`, `test-player-speed.html` | Delete them, or move them to `tools/` or `sandbox/`. |
| 3.10 | **Unbounded caches** (`ObjectLoader` model cache, `CharacterAnimationSystem` clip cache). | `ObjectLoader.ts:17-38`, `CharacterAnimationSystem.ts:486` | Use LRU caps, and evict the caches on level unload. |

---

## 4. Vulnerabilities & robustness (P2)

| # | Issue | Risk | Fix |
|---|---|---|---|
| 4.1 | `innerHTML` / template injection in `TitleScreen`, `MenuSystem`, `BattleSystem` and `DialogueSystem` UI builders. | None today, because the data is static. It becomes XSS as soon as NPC names, dialogue or save data come from JSON, mods or the network. | Build DOM with `textContent`, or add a tiny `html\`\`` tagged template that escapes interpolations. Lint with `no-unsanitized`. |
| 4.2 | `JSON.parse(localStorage…)` without schema validation (`GameFlags`, `ObjectManager`, `ConfigManager`, `ParameterManager`, `SpawnSystem`, `BattleActionConfig`). | Corrupted or tampered storage leads to boot failure or invalid state. | Use `zod` / valibot schemas, a version key, and fall back to defaults on failure. The debug editor's layout loader already validates field by field. |
| 4.3 | **Debug and cheat globals are always exposed** on `window` (`threeJSApp`, `toggleDebug`, terrain helpers, spawn helpers). | Trivial cheating; widens the attack surface if multiplayer or leaderboards arrive. | Gate them behind `import.meta.env.DEV` or a build flag. In production, keep only `toggleDebug` behind a long-press or secret gesture. |
| 4.4 | **Listener leaks.** `CameraManager.dispose` passes fresh bound callbacks, and `TitleScreen` uses an anonymous key listener. | Duplicate handlers after scene re-entry. | Store bound handlers as fields, or use an `AbortController` per system (`addEventListener(..., { signal })`). |
| 4.5 | Battle restart uses `window.location.reload()`. | Loses state, and is slow on mobile. | Add a scene-reset path (`GameContext.resetLevel()`). |
| 4.6 | **The debug editor previously leaked a `setInterval`** (battle-cam status). | CPU drain after toggling debug repeatedly. | **Fixed:** intervals are tracked in `DebugGUIManager.intervals` and cleared in `dispose()`. |
| 4.7 | `.env*` is ignored (Vercel added this), but there is no secret scanning. | Accidental key commits. | Enable GitHub secret scanning and a pre-commit `gitleaks`. |

---

## 4b. Ability system (implemented)

Abilities are now a data-driven, three-layer system
(Combat / Field / Shared) in `src/systems/abilities/`. See
[`ABILITY_SYSTEM.md`](./ABILITY_SYSTEM.md). Architectural notes:

* **`AbilityRuntime` is a mini composition root.** It is the template for the
  `GameContext` proposed in 3.1 and 3.2. `AbilitySystem` depends only on the
  `FieldServices` and `BattleAbilityContext` interfaces.
* **Field interactables register real colliders** (walkable and climbable boxes)
  with CollisionSystem and ClimbSystem. They inherit the heightmap limits from
  §1. A frozen pillar or a grown vine is a box, not a mesh collider. Moving to a
  BVH (1.3.2) would let interactables provide arbitrary shapes.
* **The ability menu takes keyboard input through a capture-phase listener plus
  `stopImmediatePropagation`.** This is another ad-hoc modal (3.3, 3.4). It
  should become a `ModalStack` entry.
* **Battle now has a `resolving` phase** that blocks input while an ability
  animates. Enemy statuses live in `BattleSystem.enemyStatus` and are rebuilt
  for every battle.
* **The learned set lives in `localStorage` without schema validation (4.2).**
  `learnAllOnStart` must be turned off and progression hooked up before release.

---

## 5. Suggested order of work

1. Blender: split `COL_Static` into the `COL_*` categories (1.3.1). Cheap, and it
   unblocks everything else.
2. `three-mesh-bvh` capsule controller for player and NPCs (1.3.2–1.3.4). Then
   delete the heightmap wall heuristics.
3. `ModalStack` + `InputSystem` action routing (3.3, 3.4).
4. `ShotDirector` with occlusion, hold API and arc transitions (§2.2).
5. Extract `OceanLODSystem` and `LandSystem`, and add `GameContext` (3.1, 3.2).
6. Hardening sweep (§4).
