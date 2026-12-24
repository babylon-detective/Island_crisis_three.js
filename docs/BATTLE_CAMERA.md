# Battle Camera System — Design & Implementation Notes

This document summarizes the recent redesign of the battle camera system (cut-based, punchy edits) and provides integration and migration notes for engineers.

**Overview**

- Design philosophy: prefer hard cuts between fixed camera positions to prioritize readable, punchy combat beats. Every battle opens on a static `wideAction` establishing shot — driven by the same SHOT_PARAMS system as every other cut, no hardcoded framing — before settling on `attackerFocus` ("manga-panel" rhythm).
- Two modes: Menu/Idle (readable, ¾ isometric) and Event shots (attacker/impact/reaction/enemy-focus/etc.).

**New Shot Types (BattleShotType)**

- `menuIdle` — ¾ isometric overview; the base menu camera framing for turns and UI clarity.
- `attackerFocus` — medium low-angle on the acting player (wind-up emphasis).
- `strikeImpact` — tight shot focused on the point of melee impact.
- `targetReaction` — cut to the target receiving hit (recoil/damage flash).
- `enemyFocus` — low-angle dramatic framing for enemy attacks.
- `playerReaction` — player receiving hit (mirrors `targetReaction`).
- `deathHold` — wider deliberate hold for enemy death animations.
- `wideAction` — broad framing for spells/area effects.
- `overShoulder` — utility behind-player-to-enemy shot (kept for transitions).

Legacy aliases remain supported: `establishing`, `playerCloseUp`, `enemyCloseUp` map to equivalent new shots.

**Shot Semantics**

- Default behavior: hard cuts (instantly place camera at computed `pos`/`lookAt`) and hold for the configured `duration`.
- Optional interpolation: shots may opt into smooth interpolation by setting `hardCut: false` on the `BattleCameraShot`.
- Opening beat: every battle hard-cuts to `wideAction`, holds briefly (~1.2s), then hard-cuts to `attackerFocus` for the player's first turn. No custom sweep/interpolation — both cuts read from SHOT_PARAMS (desktop) / SHOT_PARAMS_MOBILE (mobile), so the establishing shot is fully tunable in the debug GUI.

**Default FOVs**

- `menuIdle`: 48
- `attackerFocus`: 38
- `strikeImpact`: 34
- `targetReaction` / `playerReaction`: 40
- `enemyFocus`: 36
- `deathHold`: 44
- `wideAction`: 52
- `overShoulder`: 50

(These defaults are defined in `src/systems/BattleCameraController.ts`.)

**Player / Enemy Sequences (high-level)**

- Player attack flow:
  1. `attackerFocus` — wind-up and player attack anim.
  2. `strikeImpact` — player teleports to strike range; damage is applied when the swing connects (`impactDelay`, ~45 % into the attack clip), not at the end of the shot.
  3. `targetReaction` (or `deathHold`) — enemy shows damage/death.
  4. return to `menuIdle` (or remain on `deathHold` for defeated targets).

- Enemy attack flow:
  1. `enemyFocus` — dramatic low-angle on enemy (attack anim).
  2. `playerReaction` — player receives hit, damage displayed.
  3. `menuIdle` — return to overview and unlock input.

These sequences are implemented in `src/systems/BattleSystem.ts`.

**API / Data Structure Changes**

- `BattleCameraShot` now includes `hardCut?: boolean` (default true). When `hardCut` is true, the controller instantly positions the camera; otherwise it interpolates during the shot.
- `BattleShotType` expanded to include the new semantic shot names. Old names remain accepted as aliases.
- `BattleCameraController` uses `playSequence(shots: BattleCameraShot[])`, `cutTo(type: BattleShotType)`, and `skipSequence()` as before, but `cutTo` now uses `menuIdle` and other new shots.

Key edited files:
- [src/systems/BattleCameraController.ts](src/systems/BattleCameraController.ts)
- [src/systems/BattleSystem.ts](src/systems/BattleSystem.ts)
- [src/systems/CameraManager.ts](src/systems/CameraManager.ts)

**Integration Notes**

- `BattleSystem` now composes sequences using the new shot types. The controller defaults to hard cuts — sequences should be designed with instant cuts in mind.
- To keep combat snappy, keep most shot durations short (0.2–0.4s). Reserve longer holds for deaths or important events.
- For any skill that needs a wider frame (AOE spells), use `wideAction` with a longer duration and `hardCut: true`.

**Migration Guidance**

- Any code that previously referenced `establishing`, `playerCloseUp`, `enemyCloseUp` will continue to work — those names are still accepted (aliases). Prefer the new semantic names when authoring new sequences.
- If you previously relied on lerped camera motion between shots, explicitly set `hardCut: false` on the `BattleCameraShot` and ensure durations accommodate interpolation.

**Occlusion (dialogue and battle)**

Dialogue and battle shots are authored as fixed offsets, so on their own they can end up behind a wall, under terrain, or behind a character. `src/systems/CameraOcclusion.ts` checks every shot before it goes on screen. The field camera keeps its own per-frame pull-in in `CameraManager.updateThirdPersonCamera`.

- **What blocks a shot:** the camera collision meshes the field camera uses (level visible and `COL_*` meshes, scene objects, climb platforms), plus a 0.35 m × 1.8 m capsule for each character. Skinned-mesh raycasts hit the bind pose, so characters use capsules.
- **What must be visible:** the chest and head of each subject. `SHOT_SUBJECTS` in `BattleCameraController.ts` sets the subject of each shot: the party anchor (`attackerFocus`, `playerReaction`, `victoryPose`), the enemy (`targetReaction`, `enemyFocus`, `deathHold`, `overShoulder`), or both (`menuIdle`, `wideAction`, `strikeImpact`). In dialogue the subject is the speaker.
- **Focus actors:** `BattleSystem` passes the ids of the two framed actors (`focusIdsFor`) through `updateBattlePositions` / `enterBattleMode` / `retarget`. In dialogue these are the speaker and the player. Focus actors are never blockers and are never hidden.
- **Search order** (`CameraOcclusion.solve`):
  1. the authored pose;
  2. turns of ±15°, ±30° and ±50° around the subject;
  3. the same turns raised 0.6 m;
  4. the mirrored side of the line of action (battle only), with turns;
  5. pulling in toward the subject, with the FOV widened so the subject keeps its size (capped at 75°).

  A pose that is clear of level geometry but not of characters is used with those characters hidden. If nothing is clear, the authored pose is kept and the shot reports `blocked`.
- **Hiding:** a character is hidden by moving its object tree to render layer 30, so it also stops casting a shadow. Render layers don't interfere with `visible`, which DistanceLOD and the victory screen also set. Hidden characters are replaced at each new shot and restored when the camera leaves dialogue or battle (including menu and victory).
- **During a shot:** tweens, `hardCut: false` shots and the dialogue ◀▶ sweep pull in before walls every frame. Any character crossing the line of sight is hidden. A held cut is rechecked every 0.2 s (0.25 s in dialogue), but only to hide characters that step in (for example an attacker jumping to its target), never to move the camera, so held shots don't jitter.
- **Debugging:**
  - Use `cameraOcclusion(false)` / `cameraOcclusion(true)`, or the *Occlusion* checkbox in the debug editor's Battle Camera and Dialogue Camera folders, to compare against the authored shots.
  - `cameraShotReport()` prints, for the current battle positions, each shot's status (`clear` / `adjusted` / `hidden` / `blocked`), the candidate it used, who it hides and how long the solve took. In dialogue it prints the current shot.
- **Re-staging** (`BattleSystem.stageClusterBattlePositions`): the fighters stand 8 units apart along the player → enemy line, but that layout is scored for clear ground first (`scoreLayout`, 0 = clear):
  - 3 for each slot without dry ground within 0.8 m of the fight's floor (a wall, cliff, slope or water);
  - 2 for each slot with a wall between it and the centre;
  - 1 for each blocked camera-room probe: 4.5 m over each side's shoulders and to both flanks of the centre, where the battle shots put the camera.

  If the score isn't 0, `findClearLayout` tries turns of the axis (±30° up to 180°) and shifts of the centre (2.5 m and 5 m in 8 directions, only to ground reachable without crossing a wall). It uses the cleanest layout, with a small cost per metre and per turn so small moves win ties. The fight stays put if nothing nearby is cleaner. The player returns to where the fight began afterwards. Tuning is in `STAGING` at the top of `BattleSystem.ts`; `battleRestage(false)` turns it off, and `battleRestage()` prints the last decision (also logged in the `⚔️ Staging` line). Very tight spots with no clear ground nearby can still report `blocked`.

**Testing & QA**

- Playthrough checklist:
  - Enter battle and verify it opens on `wideAction`, holds briefly, then cuts to `attackerFocus`.
  - Trigger a player attack — verify the sequence: `attackerFocus` → `strikeImpact` → `targetReaction` (or `deathHold`).
  - Trigger an enemy attack — verify: `enemyFocus` → `playerReaction` → `menuIdle`.
  - Test skip behavior: rapid taps while camera is busy should invoke `skipSequence()` and return to `menuIdle`.
  - Test magic/AOE skills with `wideAction` to ensure effects remain readable.
  - Fight next to a wall, under trees and indoors with a full party and several enemies, then run `cameraShotReport()`: no shot should be `blocked` in open areas, and hidden allies or bystanders must reappear after the battle (skip, escape, victory, defeat).
  - Start a fight with your back to a wall or a cliff edge: the `⚔️ Staging` log should say `re-staged`, nobody should stand inside a wall or in water, and after the battle you should be back where it began.

**Notes for Designers / Animators**

- Keep attack and impact keyframes short and readable at the chosen shot distances. Tight shots (`strikeImpact`) favor clear silhouettes and a single dominant motion.
- Death animations should have a clear pose intended to be held by `deathHold` for visibility.

---

If you'd like, I can also add example sequences (JSON snippets) for common skills and a small visual test harness to cycle through shots interactively. Let me know which you'd prefer next.