# Island Crisis — System Architecture & Pipeline Reference

Complete documentation of the Blender ↔ Three.js workflow covering environment,
character, animation, collision, and shader pipelines.

---

## Table of Contents

1. [Controls](#controls)
2. [Environment Pipeline](#environment-pipeline-blender--threejs)
3. [Character Pipeline](#character-pipeline-blender--threejs)
4. [Animation Pipeline](#animation-pipeline)
5. [Collision Pipeline](#collision-pipeline)
6. [Shader Pipeline (GLSL)](#shader-pipeline-glsl)
7. [TSL Status](#tsl--three-shading-language)
8. [Console Commands](#console-commands)
9. [Debug System](#debug-system)
10. [Build & Config](#build--config)
11. [Blender Scripts](#blender-scripts)

---

## Controls

### Camera

The gameplay camera is a single third-person follow camera; there is no
camera-cycle button (`C` / gamepad `R3` are not bound) and no scroll zoom.
The mouse / trackpad (pointer lock from the start; `Esc` stops mouse look, a
click resumes it), the right stick or a touch drag rotate it. Left click (trackpad
click / tap) = `K`: talk, pick up, confirm. Right click (two-finger click / tap,
Ctrl+click) = `L`: fight, back. Free View is a debug-only camera reachable from the
browser console (`switchCamera('freeview')`).

### Player Movement

| Input | Action |
|-----|--------|
| **W / A / S / D** · left stick · tap ground | Move |
| **Mouse** · right stick · drag | Look around |
| **Shift** · gamepad **L3** · double-tap + hold | Run (hold) |

### Automatic (contextual) moves

There is **no crouch or climb button**, and no free jump — the controller
reacts to the terrain on its own (`PlayerController`). Jumping happens only at
marked **jump spots** (`src/config/jump-spots.json`, `JumpSpotSystem`):

| Situation | What happens |
|---|---|
| Standing at a jump spot, facing its landing | A `JUMP` word shows: confirm (`K` / `A` / click) or tap it to leap along an arc to the landing point |
| Running for ~3 s | Run turns into a sprint |
| Holding movement toward a climbable ledge (~0.15 s) | Auto-climb |
| Walking into a wall / heavy object | Push animation; you slide along walls instead of climbing them |
| Walking into deep water | Swim; walking out onto land stands you up |
| Walking off a ledge | Fall and land automatically |
| Near a person / enemy / item | TALK / FIGHT / `!` prompt — confirm (`K` / `A` / tap) or fight (`L` / `B` / tap) |

The `crouch_idle` / `crouch_walk` clips are still registered (browsable in the animation browser) but have no state-machine states.

### Unified controls (menus, talk, battle)

Keyboard `J I K L` mirrors gamepad `X Y A B`. There is **one confirm button**.
Outside battle there is **no cancel button**: every list ends with an opt-out
slot (`↩ Close`, `↩ Back` or `↩ Stay`), and a menu closes with the same control
that opened it. In battle, `L` / `B` steps back one menu layer.

| Keyboard | Gamepad | Touch | Action |
|---|---|---|---|
| **K** / left click | **A** | A button / tap item | Universal confirm: talk, continue, pick up, use highlighted entry |
| **L** / right click | **B** | B button | Fight (start a battle near an enemy) · in battle: back one layer |
| **X** or **J** | **X** | ⚡ | Toggle **Quick Menu**: Items ring + Abilities ring (field and dialogue; not battle) |
| **Z** or **I** | **Y** | ≡ | Toggle **Deep Menu** (VITALS · PARTY · COMBAT · ABILITIES · LOADOUT · MACRO · ACTIONS cards; not battle) |
| **O / U** | **RB / LB** | leader chip ⇄ | Next / previous **party leader** in the field (2+ members): you take that member's body and field kit |
| **A / D**, ← → | ◀ ▶ | swipe / ◀ ▶ | Move highlight: ring slot, Menu card, battle action or target |
| **W / S**, ↑ ↓ | ▲ ▼ | swipe / ▲ ▼ | Switch ring tier, Menu row, dialogue choice |
| **Enter** | **Start** | IC button | Pause (RESUME · CONTROL GUIDE · HUB) — the Control Guide shows every control for the device you're using |
| hold toward ledge | hold toward ledge | hold toward ledge | Auto-climb |

**Gamepad movement:** from half tilt upward the left stick moves exactly as fast
as the D-pad, in any direction; lighter tilts creep. Tune it under **Camera ›
🎮 Gamepad move**.

**Swimming NPCs:** NPCs follow the player's swim rules (`SWIM_RULES` in
`WaterSystem.ts`): deeper than 1.3 m they float with the swim / swim_idle clips,
moving at 60 % speed, and below 1.0 m they stand up and walk out.

**Gamepad camera:** the right stick has a radial deadzone, a response curve
(fine near the centre) and an eased turn rate (about 170°/s, rising when held at
full tilt). Tune it in the debug editor (F2) under **Camera › 🎮 Gamepad look**;
your values are saved. See `docs/INPUT_CONTROL_ARCHITECTURE.md` › Gamepad.

**Battle (party vs party):** each living party member, fastest first, picks a
command: ◀ ▶ and confirm, then a target (an enemy, or a party member for heals
and items). `L` / `B` steps back a layer, and from the action bar back to the
previous member. When everyone has chosen, all commands play out in speed
order, misses included, and then the enemy side answers, each enemy attacking a
party member. The faster side (average SPD + a roll; whoever started the fight
gets a bonus) acts first. `X` or `J` / gamepad `X` / `AUT` opens the **Auto** menu
(Replay · Auto-Act · Set-Actions · Macros edited in the Deep Menu MACRO card); the
chosen mode repeats every round until `L` / `B` / right click stops it. ATK dashes in (melee / unarmed) or fires from place
(ranged weapon); spells and items are used in place with their own animation
and GLSL VFX. A fallen ally skips turns until revived (Phoenix Down, Revive);
after a win fallen allies return with 1 HP. If the whole party falls it's
Game Over, back to the title screen. See [`docs/PARTY_AND_TURNS.md`](docs/PARTY_AND_TURNS.md).

**Field leader:** with allies travelling, `O` / `U` (gamepad `RB` / `LB`, touch:
the leader chip beside the moon) swaps who leads. Your body takes the leader's
colours and the Quick Menu ABL ring shows the leader's **field kit** (Ember:
Grind, Burst, Pound, Lift · Vesper: Growth, Reveal, Douse, Mind Read · Sol:
Force, Lash, Hover, Whirlwind). Those verbs are exclusive, so each ally's
**trial** (a sealed cache east, a hidden grove west, a far switch south) needs
them in the lead. The Deep Menu **PARTY** card shows each member on a turntable
(drag, `Q` / `E`, right stick) with stats, battle abilities and field kit.

**Saving:** progress is kept only when you **record the journey** with the
glowing white **Keeper** (5 slots). The Keeper appears at the unlocked anchor
nearest you and moves as the story opens up. Title `CONTINUE` (under `START`)
picks a slot; `START` begins a new journey without touching the slots. See
[`docs/SAVE_SYSTEM.md`](docs/SAVE_SYSTEM.md).

See [`docs/ABILITY_SYSTEM.md`](docs/ABILITY_SYSTEM.md) for the full Combat / Field / Shared hierarchy.

### Animation Browser

| Key | Action |
|-----|--------|
| **`` ` ``** (backtick) | Toggle animation browser overlay |
| **↑ / ↓** or scroll | Select clip |
| **← / →** | Adjust playback speed (0.1× – 3.0×) |
| **Space** | Pause / resume |
| **Esc** | Close |

While the browser is open, the `AnimationStateMachine` is automatically
disabled so it doesn't override manual clip selection.

### Other

| Key | Action |
|-----|--------|
| **F12** | Open browser console |
| **Ctrl/Cmd + D** | Toggle debug mode |
| **P** | Print performance stats |
| **`#debug`** in URL | Enable debug GUI on load |

### Moon cycle & battle music

The moon icon at the top center of the screen shows the island's moon. It advances one phase every **48 footsteps**, in the order new → waxing → full → waning. One pass through all four is one **rotation**.

The four pips under the icon show your place in the rotation. The current pip fills as you walk.

The phase picks the battle theme:
- the loops are in `public/music/moonbattle-loops/moonbattle-<phase>.ogg`;
- each has an `.m4a` copy for browsers that can't play Ogg Opus.

At the start of each rotation there's a 15 % chance that its full moon becomes an **eclipse**, which has its own theme. After 7 rotations in a row without an eclipse, the next one is forced, so one happens at least once every 8 rotations.

The state is saved in localStorage under `island-crisis.moon_v1`. The code is in `src/systems/MoonCycle.ts`, `src/systems/MoonPhaseHUD.ts` and `SoundSystem.startBattleTheme(phase)`.

---

## Environment Pipeline (Blender → Three.js)

### Workflow Diagram

```
Blender                              Three.js Runtime
───────                              ────────────────
Environment .blend
  ├─ Model/sculpt terrain
  ├─ UV unwrap (optional — shader is procedural)
  └─ Export as GLB
      │
      ▼
  public/models/environments/*.glb
      │
      ▼
  ObjectLoader.loadModelObjects()
      ├─ GLTFLoader parses GLB
      ├─ Position & scale from bounding box
      ├─ Apply land shader (ShaderMaterial) or fallback MeshStandardMaterial
      ├─ Register with ObjectManager
      └─ Bake HeightmapCollider (resolution 64)
            └─ Register with CollisionSystem
```

### Environment Models

| Model | File | Position Logic | Notes |
|-------|------|---------------|-------|
| Main terrain | `grid_01.glb` | `(size.x, 0, size.z)` from bbox | Primary gameplay area |
| Landscape island | `landscape_island.glb` | `(50 + size.x/2, 0, 0)` | Flush against +X edge |

Both models are loaded in `ObjectLoader.loadModelObjects()`. The loader:

1. Parses the GLB via `THREE.GLTFLoader`
2. Computes world-space bounding box for positioning
3. Traverses all child meshes:
   - If `landUniforms` is set → creates a `ShaderMaterial` with the land shader
   - Otherwise → `MeshStandardMaterial` with the original colour (lerped 45% toward white), `metalness: 0.1`, `roughness: 0.8`
4. After positioning, bakes a `HeightmapCollider` at resolution 64 and registers it with `CollisionSystem`

### Adding a New Environment Model

1. Model in Blender, export as GLB to `public/models/environments/`
2. In `ObjectLoader.loadModelObjects()`, add a `loadGLTFModel()` call with position/scale
3. After the model loads, bake and register a heightmap:
   ```ts
   const hm = HeightmapCollider.fromObject(model, 64, 'my-model-id')
   this.collisionSystem.registerHeightmap(hm)
   ```

### Level System

`LevelBuilder` provides JSON-driven level loading via `LevelDescriptor` configs in `config/levels/`.

Supported object types: `box`, `sphere`, `cylinder`, `plane` (primitives) and GLB model references.
Each object can specify collision type: `box`, `sphere`, `cylinder`, `mesh`, or `none`.

---

## Character Pipeline (Blender → Three.js)

### Workflow Diagram

```
Blender                              Three.js Runtime
───────                              ────────────────
Character .blend
  ├─ Model low-poly character
  ├─ Rigify rig (or any skeleton)
  │
  ├─ Option A: Run rename_rigify_to_ual.py
  │   └─ Renames DEF- bones to UAL convention
  │
  ├─ Option B: Run rerig_to_ual_skeleton.py    ◄── RECOMMENDED
  │   ├─ Imports UAL skeleton from UAL1_Standard.glb
  │   ├─ Aligns & scales to character
  │   ├─ Transfers vertex weights
  │   ├─ Parents mesh to UAL armature
  │   └─ Deletes old Rigify armature
  │
  └─ Export as GLB (65 UAL bones)
      │
      ▼
  public/models/characters/*.glb
      │
      ▼
  ObjectLoader → PlayerController
      ├─ GLTFLoader parses GLB + skeleton
      ├─ Auto-scale to capsule height (1.8 units)
      ├─ Apply cel-shaded ShaderMaterial
      │     (default-character-vertex/fragment.glsl)
      ├─ GPU skinning via boneTexture
      └─ Wire to CharacterAnimationSystem
            └─ AnimationMixer + StateMachine
```

### Character Model

| Property | Value |
|----------|-------|
| File | `Ideal_Low_Poly_Male_01.glb` |
| Location | `public/models/characters/` |
| Skeleton | UAL/UE-style (65 joints) |
| Bone naming | `pelvis`, `spine_01`, `upperarm_l`, `thigh_r`, etc. |

The character was originally rigged with Blender Rigify and then re-rigged
using `scripts/blender/characters/rerig_to_ual_skeleton.py` to use the actual UAL skeleton from
`UAL1_Standard.glb`. This ensures 65/65 bone names match exactly, eliminating
the need for runtime bone remapping.

The body is 11 separate meshes, so neighbouring parts need matching weights or the
seams open. `fix_weights.py` solves the weights once for the whole body and
writes them to every part. The GLB holds 47 clips, including the held poses
`Ginga_01` and `Rasteira_01` (not wired into the game's animation sets yet).

### Player Configuration

| Property | Default | Unit |
|----------|---------|------|
| `height` | `1.8` | world units |
| `radius` | `0.5` | world units |
| `mass` | `70` | kg |
| `walkSpeed` | `1.4` | m/s |
| `runSpeed` | `5.0` | m/s |
| `jumpForce` | `8.0` | |
| `gravity` | `20.0` | m/s² |
| `groundCheckDistance` | `0.3` | world units |

Walk and run speeds are tuned to match the UAL animation cycle lengths so
character feet don't slide.

### GPU Skinning

The character vertex shader (`default-character-vertex.glsl`) implements full
GPU skeletal skinning:

- Uses `boneTexture` (data texture of bone matrices) — the standard Three.js
  skinning path for `SkinnedMesh`
- `getBoneMatrix(float i)` reads 4 texels per bone via `textureSize(boneTexture, 0).x`
  (Three.js r176 removed the deprecated `boneTextureSize` uniform)
- 4-weight linear blend skinning applied to both position and normal
- Guarded by `#ifdef USE_SKINNING`

### Bone Mapping Reference (UAL ↔ Rigify DEF-)

If using a Rigify character **without** re-rigging, runtime bone remapping is
available via `buildQuaterniusToRigifyRemap()`. Core mapping (18 bone pairs):

| UAL (UE-style) | Rigify DEF- |
|---|---|
| `pelvis` | `DEF-spine` |
| `spine_01` / `02` / `03` | `DEF-spine.001` / `.002` / `.003` |
| `neck_01` | `DEF-spine.004` |
| `Head` | `DEF-spine.006` |
| `clavicle_l` / `_r` | `DEF-shoulder.L` / `.R` |
| `upperarm_l` / `_r` | `DEF-upper_arm.L` / `.R` |
| `lowerarm_l` / `_r` | `DEF-forearm.L` / `.R` |
| `hand_l` / `_r` | `DEF-hand.L` / `.R` |
| `thigh_l` / `_r` | `DEF-thigh.L` / `.R` |
| `calf_l` / `_r` | `DEF-shin.L` / `.R` |
| `foot_l` / `_r` | `DEF-foot.L` / `.R` |
| `ball_l` / `_r` | `DEF-toe.L` / `.R` |

**Intentionally unmapped:** `root` (would double-transform hip), `DEF-spine.005`
(Rigify neck-tip, no UAL equivalent), twist bones (`*.001`), 30 finger bones
(model has no finger geometry).

---

## Animation Pipeline

### Architecture

```
┌──────────────────────────┐
│   AnimationClipRegistry  │  Central library of available animation sets
│  (singleton)             │  registered at boot time from animation-sets.json
└────────────┬─────────────┘
             │ provides AnimationSet
┌────────────▼─────────────┐
│ CharacterAnimationSystem │  Loads GLB clips, creates THREE.AnimationMixer
│  • registerCharacter()   │  per character, handles crossfade transitions,
│  • crossfadeTo()         │  caching, lazy loading, and playback.
│  • update(deltaTime)     │
└────────────┬─────────────┘
             │ driven by
┌────────────▼─────────────┐
│  AnimationStateMachine   │  Priority-based FSM that maps game state
│  • setParams(…)          │  (speed, grounded, jumping…) to animation
│  • update(deltaTime)     │  clip transitions with crossfade.
└──────────────────────────┘
```

### Animation Source

| Property | Value |
|----------|-------|
| Pack | Quaternius Universal Animation Library |
| File | `UAL1_Standard.glb` (~7.7 MB, packed) |
| Location | `public/models/animations/quaternius/` |
| Skeleton | 65-joint UE-style |
| Total clips (packed) | 45 |
| Registered clips (used) | 22 |

See [`public/models/animations/quaternius/README.md`](public/models/animations/quaternius/README.md)
for the full clip inventory.

### Supported Formats

- **Packed** (recommended): Single GLB with multiple clips. Use
  `registry.registerQuaterniusPackedSet()`. Default configuration.
- **Split**: One GLB per clip. Use `registry.registerQuaterniusSet()`.

### Animation State Machine

The player state machine has **14 states** and **15 priority-sorted transitions**.
Higher priority wins when multiple conditions are true simultaneously.

#### States

| State | Clip | Auto-transition | Next | Crossfade |
|-------|------|:-:|------|-----------|
| `idle` | `idle` | | | |
| `walk` | `walk` | | | |
| `run` | `run` | | | |
| `walk_backward` | `walk_backward` | | | |
| `run_backward` | `run_backward` | | | |
| `strafe_left` | `strafe_left` | | | |
| `strafe_right` | `strafe_right` | | | |
| `jump` | `jump` | yes | `fall` | 0.1s |
| `fall` | `fall` | | | |
| `land` | `land` | yes | `idle` | 0.1s |
| `attack` | `attack` | yes | `idle` | 0.15s |
| `death` | `death` | | | |

#### Transitions (descending priority)

| Priority | From | To | Condition |
|----------|------|----|-----------|
| 100 | `*` | `death` | `isDead` |
| 90 | `*` | `attack` | `isAttacking && isGrounded` |
| 82 | `jump` | `fall` | `!isGrounded && isFalling` |
| 80 | `idle/walk/run` | `jump` | `isJumping` |
| 75 | `fall` | `land` | `isGrounded` |
| 70 | `idle/walk/run` | `fall` | `isFalling && !isGrounded` |
| 40 | `*` | `run` | `isRunning && speed > 0.5 && isGrounded` |
| 30 | `*` | `walk` | `speed > 0.2 && !isRunning && isGrounded` |
| 0 | `*` | `idle` | `speed ≤ 0.2 && isGrounded` |

#### Parameter Thresholds (tuned for walkSpeed 1.4 / runSpeed 5.0)

| Parameter | Source | Threshold |
|-----------|--------|-----------|
| `speed` | `velocity.length()` | idle ≤ 0.2, walk > 0.2, run > 0.5 |
| `isJumping` | `velocity.y > 2.0` | |
| `isFalling` | `velocity.y < -3.0` | |
| `isRunning` | Shift key held | |
| `isGrounded` | collision system ground check | |

### Adding New Animations

1. Drop the GLB in `public/models/animations/quaternius/`
2. Add an entry in `config/animation-sets.json` with `name`, `path`, `loop`, `timeScale`
3. Add a new `AnimState` in `createPlayerStateMachineConfig()` in `AnimationStateMachine.ts`
4. Add corresponding `AnimTransition` rules with appropriate priority

### Procedural Animation System

`AnimationSystem.ts` is a separate **procedural tween system** for
decorative objects (position, rotation, scale, material). Supports easing
functions: `linear`, `easeInOutCubic`, `easeOutElastic`, `easeInOutQuad`.
Not used for character skeletal animation.

---

## Collision Pipeline

> ⚠️ The current heightmap-based collision cannot represent stairs, walls or
> interiors in `level_01.glb`. See [`docs/ENVIRONMENT_COLLISION_PLAN.md`](docs/ENVIRONMENT_COLLISION_PLAN.md)
> for the planned overhaul.

### Architecture

```
                        getGroundHeightOptimized(x, z)
                                    │
                    ┌───────────────┼───────────────┐
                    ▼               ▼               ▼
             HeightmapCollider  HeightmapCollider  Raycast against
             (grid-01, O(1))   (island, O(1))     landMeshes[]
                    │               │               │
                    └───────┬───────┘               │
                            ▼                       ▼
                     max(heightmap results, raycast result)
                                    │
                                    ▼
                            ground height Y
                                    │
                         PlayerController.update()
                            capsule collision
```

### HeightmapCollider

Bakes ground heights from any `Object3D` at load time for O(1) runtime queries.

**File:** `src/systems/HeightmapCollider.ts`

**Baking process** (`fromObject(object, resolution, id, padding)`):

1. Compute world-space bounding box with optional padding (default 0.5)
2. Build grid preserving aspect ratio (longest axis = `resolution` cells, default 64)
3. Collect all child `THREE.Mesh` objects
4. For each grid cell, raycast straight down from `bbox.max.y + 100`
5. Take the highest upward-facing intersection (face normal Y > 0.3)
6. Store heights in `Float32Array` (row-major), `-Infinity` for misses

**Runtime query** (`getHeight(x, z)`):

- Returns `null` if `(x, z)` is outside bounds
- Bilinear interpolation across the 4 surrounding grid corners
- Nearest-neighbour fallback when a corner has `-Infinity`
- O(1) time complexity — no raycasting at runtime

**Rebake support:** When a model's transform changes (scale, position, rotation),
call `collisionSystem.rebakeHeightmap('id')` or `rebakeAllHeightmaps()`.
The collider re-samples from the stored source `Object3D` reference.

### CollisionSystem

**File:** `src/systems/CollisionSystem.ts`

| Property | Default | Purpose |
|----------|---------|---------|
| `groundHeightOffset` | `0` | Additive offset to all ground queries |
| `cacheTimeout` | `500` ms | Ground height cache TTL |
| `maxRaycastDistance` | `200` | Max ray length |
| `positionThreshold` | `0.1` | Min movement to invalidate cache |

**Ground height query** (`getGroundHeightOptimized(x, z)`):

1. **Heightmap pass (O(1)):** Iterates all registered `HeightmapCollider`s,
   calls `hm.getHeight(x, z)`, takes the maximum height found.
2. **Raycast pass:** For each registered `landMesh` whose bounding box contains
   `(x, z)`, casts a ray straight down, filters to upward-facing normals only
   (`worldNormal.y > 0.5`), takes the highest hit.
3. **Result:** Returns `max(heightmap, raycast)`, or `-2.0` (ocean level) if no land.

**Collision volumes:** `box`, `sphere`, `capsule` — each registered with
position, rotation, and dimensions.

**Player collision:** Capsule-based. The `PlayerController` checks ground
contact via `getGroundHeightOptimized()` and wall collisions via 5-direction
raycasts from capsule centre.

### Heightmap API (CollisionSystem)

```ts
// Register a baked heightmap
collisionSystem.registerHeightmap(heightmap: HeightmapCollider)

// Re-bake after model transform changes
collisionSystem.rebakeHeightmap('grid-01')    // single
collisionSystem.rebakeAllHeightmaps()          // all

// Console command
rebakeCollision()          // re-bake all
rebakeCollision('grid-01') // re-bake specific
```

---

## Shader Pipeline (GLSL)

All shading uses raw GLSL via `THREE.ShaderMaterial`. Shader source files are
imported as ES modules via `vite-plugin-glsl` and cached in the `SHADERS`
registry (`src/shaderImports.ts`).

### Shader Inventory

| Shader | Vertex | Fragment | Used By |
|--------|--------|----------|---------|
| **Land** | `land-vertex.glsl` | `land-fragment.glsl` | Level materials named `Land` |
| **Sand** | `sand-vertex.glsl` | `sand-fragment.glsl` | Level materials named `Sand` |
| **Concrete** | `concrete-vertex.glsl` | `concrete-fragment.glsl` | Level materials named `Concrete` |
| **Wood** | `wood-vertex.glsl` | `wood-fragment.glsl` | Level materials named `Wood` (tree sway patches it, see Tree sway) |
| **Ocean** | `ocean-vertex.glsl` | `ocean-fragment.glsl` | Multi-LOD ocean surface |
| **Character** | `default-character-vertex.glsl` | `default-character-fragment.glsl` | Player & NPC meshes |
| **Hologram** | `hologram-vertex.glsl` | `hologram-fragment.glsl` | The save Keeper's halo |
| **Silhouette** | `silhouette-vertex.glsl` | `silhouette-fragment.glsl` | Distance LOD stand-ins |
| **Title Screen** | `titlescreen-vertex.glsl` | `titlescreen-fragment.glsl` | Title screen effect |

The retro post-process (`RetroPostProcessingSystem`) and the battle VFX (`src/shaders/vfx/`) keep
their shaders inline or in their own folder. Other level materials stay `MeshStandardMaterial`.

### Common Lighting Chunks

`src/shaders/common/lighting-vertex.glsl` and `lighting-fragment.glsl` are
`#include`d into the land shaders (replaced at import time via string
substitution in `shaderImports.ts`).

**Lighting fragment uniforms:** `uSunDirection`, `uSunColor`, `uSunIntensity`,
`uSpotlightPosition`, `uSpotlightDirection`, `uSpotlightColor`,
`uSpotlightIntensity`, `uSpotlightAngle`, `uSpotlightPenumbra`,
`uSpotlightDistance`, plus the shared `SCENE_LIGHT_UNIFORMS` from
`src/systems/SceneLighting.ts` (`uSkyAmbient`, `uGroundAmbient`, `uLocalLightPos[4]`,
`uLocalLightColor[4]`). Spread them into a material with `...sceneLightUniforms()`.

Shadow sampling lives in `common/shadow-fragment.glsl` (`icShadow`: RGBA depth unpack plus
2×2 PCF; `lighting-fragment.glsl` includes it, and the ocean includes it alone). Normals
and positions passed to `applyLighting` are **world space**. Configurable toon shading
levels: `TOON_LEVELS`, `TOON_ENABLED`, `RIM_STRENGTH_MULTIPLIER`.

The final image is tone-mapped (ACES) and sRGB-encoded in the retro pass. Sun shafts,
indoor lanterns and the player-following shadow frustum are covered in
[docs/LIGHTING.md](docs/LIGHTING.md).

### Land Shader

Procedural noise-based terrain with slope-dependent material blending
(grass, rock, sand).

**Uniforms:** `uTime`, `uElevation`, `uRoughness`, `uScale`, `uLandColor`,
`uRockColor`, `uSandColor`, `uMoisture`, `uIslandRadius`, `uCoastSmoothness`,
`uSeaLevel`

**Varyings:** `vPosition`, `vNormal`, `vUv`, `vElevation`, `vSlope`,
`vWorldPosition`

### Ocean Shader

Animated water with Simplex noise waves, Fresnel reflections, caustics,
depth-based colour mixing.

**Vertex uniforms:** `uTime`, `uAmplitude`, `uWindDirection`, `uWindStrength`,
`uWaveLength`, `uWaveSpeed`, `aRandom`

**Fragment uniforms:** `uTime`, `uWaterColor`, `uDeepWaterColor`, `uFoamColor`,
`uTransparency`, `uReflectionStrength`, `uSunDirection`, `uSunColor`,
`uSunIntensity`

### Character Shader (Cel-Shading)

Wind Waker–style cel-shaded rendering with a 2-light model.

**Lighting model:**
- 1–2 dominant directional lights (pushed via JS uniforms)
- Banded cel-shaded diffuse (half-Lambert → stepped by `uBands`)
- Hard specular highlight
- Fresnel rim/back light for silhouette definition
- Dark Fresnel outline edge

**Fragment uniforms:**

| Uniform | Default | Description |
|---------|---------|-------------|
| `uModelColor` | per-mesh | Base colour (from GLB, lerped 45% to white) |
| `uLightDir` | `(0.5, 0.8, 0.3)` | Primary light direction |
| `uLightColor` | `(1, 1, 0.95)` | Primary light colour |
| `uLightIntensity` | `1.0` | Primary light multiplier |
| `uLight2Dir` | `(-0.4, 0.3, -0.6)` | Secondary light direction |
| `uLight2Color` | `(0.6, 0.7, 1.0)` | Secondary light colour |
| `uLight2Intensity` | `0.0` | Off by default |
| `uAmbient` | `0.55` | Ambient brightness |
| `uBrightBoost` | `0.18` | Additive emissive lift |
| `uBands` | `3.0` | Number of toon shading bands |
| `uRimColor` | `(1, 1, 1)` | Rim light colour |
| `uRimStrength` | `0.45` | Rim intensity |
| `uRimPower` | `2.5` | Rim exponent |
| `uSpecStrength` | `0.15` | Specular intensity |
| `uSpecPower` | `32.0` | Specular exponent |
| `uOutlineWidth` | `0.38` | Outline thickness |
| `uOutlineColor` | `(0.08, 0.06, 0.12)` | Outline colour |

### Retro Post-Processing

Full-screen post-process with pixelation, Bayer 4×4 dithering, colour
posterization, and depth/normal-based edge detection.

**Uniforms:** `tDiffuse`, `tDepth`, `tNormal`, `uResolution`, `uTime`,
`uPixelSize`, `uColorLevels`, `uDitherAmount`, `uContrast`, `uSaturation`,
`uEdgeThickness`, `uEdgeIntensity`, `uEdgeColor`, `uDepthEdgeThreshold`,
`uNormalEdgeThreshold`

---

## TSL / Three Shading Language

**TSL is not currently used.** All shading is raw GLSL via `THREE.ShaderMaterial`.

The codebase has a commented-out TSL import in `main.ts` and a `'tsl'` object
type in `ObjectManager`, but no actual `NodeMaterial`, `MeshPhysicalNodeMaterial`,
or `ShaderNodeObject` usage exists.

TSL is the planned migration path for WebGPU compatibility. When adopted, the
existing GLSL shaders will be ported to TSL node graphs using Three.js's
`Fn()`, `uniform()`, `attribute()` APIs, enabling the same shader code to run
on both WebGL and WebGPU backends.

---

## Console Commands

Type `help()` in the browser console to see the full list. Key commands:

### General

| Command | Description |
|---------|-------------|
| `help()` | List all commands |
| `listObjects()` | List all managed objects |
| `showSystemStatus()` | Complete system overview |
| `clearLocalStorage()` | Clear persistent state |

### Player

| Command | Description |
|---------|-------------|
| `setPlayerPosition(x, y, z)` | Teleport player |
| `getPlayerStatus()` | Current position & state |
| `togglePlayerDebug()` | Show/hide collision wireframe |
| `setMeshGroundOffset(n)` | Runtime ground offset adjustment |
| `footIKDebug(on)` | Show foot IK ground hits (green) and ankle targets (orange) |
| `footIK(on)` | Toggle foot IK (A/B on slopes and stairs) |
| `checkPlayerSpeeds()` | Report walk/run speed values |
| `diagnosePlayerIssues()` | Automated player diagnostics |

### Collision

| Command | Description |
|---------|-------------|
| `testCollisionAtPosition(x, y, z)` | Test collision at point |
| `testCollisionAtPlayer()` | Test at current player position |
| `testGroundDetection()` | Ground ray diagnostics |
| `testLandCollision()` | Land mesh collision info |
| `refreshCollisionSystem()` | Rebuild collision data |
| `rebakeCollision()` | Re-bake all heightmaps |
| `rebakeCollision('id')` | Re-bake specific heightmap |
| `showLandMeshes()` | Debug land mesh info |
| `showLandBounds()` | Log land bounding boxes |

### Camera & Debug

| Command | Description |
|---------|-------------|
| `debugCameraPlayerPosition()` | Camera/player position dump |
| `movePlayerToSafePosition()` | Move to known safe coords |
| `enableCollisionLogging()` | Enable collision debug logs |
| `disableCollisionLogging()` | Disable collision debug logs |
| `enableAllLogging()` | Turn on all log modules |
| `disableAllLogging()` | Turn off all log modules |
| `moon()` | Show the moon state (phase, step, rotation, rotations since the last eclipse) |
| `moon('eclipse')` / `moon('waxing')` … | Jump to a phase |
| `moon(4)` | Advance 4 phases (one rotation) |
| `moon('reset')` | Reset the moon cycle |
| `party()` | List the party (HP / EP / waiting) |
| `recruit('ember' \| 'vesper' \| 'sol')` | Recruit an ally at once |
| `partyReset()` | Dismiss all allies and reset their quests |
| `partyHeal()` | Restore the whole party |
| `gold(n)` | Add gold coins (default 30) |
| `lead('vesper')` / `lead()` | Set / show the field party leader |
| `save(n)` / `load(n)` | Record / restore save slot n (1–5) |
| `slots()` | List the 5 save slots |
| `keeper()` | List Keeper anchors (unlocked, visited, current) |
| `keeperGo('id')` / `keeperGo(null)` | Force the Keeper to an anchor / back to automatic |
| `keeperHere('id', 'Label')` | Put an anchor at the player's position; prints + copies its JSON |
| `keeperJSON()` | Print the whole save-points config with your edits |

---

## Debug System

### Debug GUI (lil-gui)

Enable with `#debug` in URL or **Ctrl/Cmd + D**. Panels include:

- **Player:** walkSpeed (0.5–10), runSpeed (1–20), jumpForce, gravity, meshGroundOffset
- **Camera:** mode, distance, FOV
- **Environment:** sky, lighting, time of day
- **Ocean:** wave amplitude, wind direction/strength, water colours, shadows
- **Land:** terrain params, volcanic island, shadow receiving
- **Performance:** FPS, draw calls, memory, collision timing
- **Shaders:** per-shader uniform tweaking

### Logging System

Centralized logging with module-based filtering:

Modules: `SYSTEM`, `PLAYER`, `CAMERA`, `COLLISION`, `ANIMATION`, `INPUT`,
`SHADER`, `OBJECT`, `PERFORMANCE`

Levels: `ERROR`, `WARN`, `INFO`, `DEBUG`

### Performance Monitoring

- Frame rate tracking
- Collision check timing
- Render timing
- Memory usage monitoring
- Available via `P` key or console

---

## Build & Config

### Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `three` | `^0.176.0` | 3D engine |
| `@types/three` | `^0.176.0` | TypeScript defs |
| `typescript` | `^5.7.3` | Type checking |
| `vite` | `^6.1.0` | Dev server & bundler |
| `vite-plugin-glsl` | `^1.3.0` | GLSL ES module imports |
| `vite-plugin-top-level-await` | `^1.4.4` | Top-level await support |
| `dat.gui` | `^0.7.9` | Debug GUI (legacy dep) |
| `gh-pages` | `^6.3.0` | GitHub Pages deploy |

### Scripts

| Script | Command | Description |
|--------|---------|-------------|
| `dev` | `vite` | Dev server with HMR |
| `build` | `tsc && vite build` | Type-check + production build |
| `preview` | `vite preview` | Preview production build |
| `deploy` | `gh-pages -d ./dist` | Deploy to GitHub Pages |

### TypeScript Config

- **Target:** ES2020, **Module:** ESNext, **Resolution:** Bundler
- **Strict:** true, **noEmit:** true (Vite handles bundling)

### Vite Config

- **Plugins:** `topLevelAwait()`, `glsl()` (includes `*.glsl`, `*.wgsl`, `*.vert`, `*.frag`)
- **Base:** `./` (relative paths for deployment)

---

## Collision proxies

Level collision comes from invisible `COL_<kind>_<source>` proxies (boxes, capsules,
hulls, simplified meshes). They are generated in Blender from `Land Elements` by
`scripts/blender/environments/level_01/sync_colliders.py` and carry `ic_*` metadata.
At runtime, `ObjectLoader` builds a `CollisionWorld` from them. Ground is probed from
the player's feet plus `maxStepHeight`, so interiors and upper floors work. See
`scripts/blender/README.md` for the edit → sync → export loop. The proxies are
generated from both `Land Elements` and `Building`.

## Foot IK and grounded locomotion

On stairs and slopes the player stays grounded. That covers snap-down, moving
along the slope plane, no launch off tread edges, and a smoothed visual and
camera step. `FootIKSystem` then places the feet after the animation mixer:
pelvis drop, two-bone leg IK and foot tilt. See `docs/FOOT_IK.md`.

## Tree sway

The trees in `level_01` are linked instances of two templates built by
`scripts/blender/environments/level_01/build_forests.py`. Each template carries a
`_SWAY` vertex attribute (bend weight, branch phase, leaf flutter flag). At runtime,
`TreeSwaySystem` gives those meshes sway-enabled copies of their materials and a
matching shadow depth material. The displacement follows the ocean's wind
direction. Tune it under **Land** in the debug editor with `treeSway` and
`leafFlutter`.

## Blender Scripts

Located in `scripts/blender/`, which mirrors `public/models/`. The character rig scripts below are in
`scripts/blender/characters/` and run inside Blender's scripting workspace. See
`scripts/blender/README.md` for running scripts from the terminal via `run.py`.

### `rename_rigify_to_ual.py`

Renames Rigify `DEF-` deformation bones to UAL/UE-style naming convention.

| Rigify (before) | UAL (after) |
|---|---|
| `DEF-spine` | `pelvis` |
| `DEF-spine.001` | `spine_01` |
| `DEF-upper_arm.L` | `upperarm_l` |
| `DEF-forearm.L.001` | `lowerarm_twist_01_l` |
| … | … |

**Usage:** Select armature → run script → re-export as GLB. Eliminates
runtime bone remapping.

### `rerig_to_ual_skeleton.py` (recommended)

Completely replaces the Rigify armature with the UAL skeleton from
`UAL1_Standard.glb`:

1. Imports the UAL skeleton from the GLB
2. Aligns & scales the UAL skeleton to match the character
3. Transfers vertex weights from Rigify bones to UAL bones
4. Parents the mesh to the UAL armature
5. Deletes the old Rigify armature

**Config variables:** `UAL_GLB_PATH` (path to `UAL1_Standard.glb`),
`BONES_ALREADY_RENAMED` (set `True` if rename script was already run).

### Weights, poses and export

Run on the open character file with `python3 scripts/blender/run.py <script>`, in
this order. None of them saves the `.blend`.

| Script (`scripts/blender/characters/`) | Does |
|---|---|
| `fix_weights.py` | Rebuilds the skin weights: one smooth, symmetric solve for the body, a rigid head, painted hands and feet kept, at most 4 bones per vertex. Overwrites hand-painted body weights. |
| `retarget_rigify_poses.py` | Converts `Ginga_01` / `Rasteira_01` from the old Rigify controls to the UAL skeleton. The originals stay as `<name>_rigify`. |
| `export_character.py` | Writes the `.glb` beside the `.blend`, leaving out `*_rigify` actions. |

### Diagnostic Utilities

Run in browser console to compare model and animation bone names:

```ts
import { extractBoneNamesFromModel, extractBoneNamesFromClip } from './systems/CharacterAnimationSystem'
console.log('Model bones:', extractBoneNamesFromModel(playerModel))
console.log('Clip bones:', extractBoneNamesFromClip(someClip))
```

---

## Key Files Reference

| File | Purpose |
|------|---------|
| `src/main.ts` | Entry point, game loop, system wiring |
| `src/systems/PlayerController.ts` | Player movement, capsule collision, mesh positioning |
| `src/systems/CollisionSystem.ts` | Ground queries, collision volumes, heightmap integration |
| `src/systems/HeightmapCollider.ts` | Baked heightmap grid, bilinear interpolation, rebake |
| `src/systems/ObjectLoader.ts` | GLB loading, shader assignment, model positioning |
| `src/systems/LevelBuilder.ts` | JSON-driven level loading |
| `src/systems/CharacterAnimationSystem.ts` | Skeletal animation, mixer management, crossfade |
| `src/systems/AnimationStateMachine.ts` | Priority-based FSM for animation transitions |
| `src/systems/AnimationBrowser.ts` | In-game animation clip browser overlay |
| `src/systems/AnimationSystem.ts` | Procedural tween animations for objects |
| `src/systems/CameraManager.ts` | System / shoulder / third-person / free camera |
| `src/systems/InputSystem.ts` | Keyboard, mouse, touch, gamepad input |
| `src/systems/ConsoleCommands.ts` | Browser console command registry |
| `src/systems/DebugGUIManager.ts` | Debug GUI panel setup |
| `src/systems/ParameterManager.ts` | Parameter definitions with min/max/default |
| `src/systems/RetroPostProcessingSystem.ts` | Full-screen retro post-process pass |
| `src/systems/ObjectManager.ts` | Object lifecycle, state persistence |
| `src/systems/GridSystem.ts` | Grid overlay system |
| `src/systems/HUDSystem.ts` | Heads-up display |
| `src/systems/PauseManager.ts` | Pause/resume logic |
| `src/systems/Logger.ts` | Centralized logging with module filtering |
| `src/systems/PerformanceMonitor.ts` | FPS, timing, memory tracking |
| `src/shaderImports.ts` | GLSL file registry, `#include` resolution |
| `config/animation-sets.json` | Animation clip definitions |
| `config/levels/test-level.json` | Test level descriptor |