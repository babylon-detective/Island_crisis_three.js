# Environment & Collision Overhaul — Plan

Status: **partly implemented** (2026-11-28).

* **Done:**
  * 2026-12-10: the Building collection was redesigned in a cyberpunk-Islamic style
    (`build_tower.py`, `build_pavilion.py`), keeping the original footprint and floor heights.
    A spiral stair now runs inside the tower from the beach floor to the roof kiosk.
  * 2026-12-10: the building was merged into clean `Tower_*` meshes, the stairs were rebuilt at
    character scale (0.19 m rise), and the trees became instanced forests with one trunk
    capsule per trunk (`scripts/blender/README.md`).
  * Blender proxy tooling (`scripts/blender/lib/ic_colliders`, workflow in
    `scripts/blender/README.md`) and the `ic_*` authoring contract (§3.1).
  * The `EnvElement` parser and a static `CollisionWorld` (`src/systems/collision/`).
  * `CollisionSystem` used as a facade (`getGroundHeight(x, z, fromY?)`, capsule
    push-out), and a player world-physics path (`PlayerController.updatePhysicsWorld`).
  * NPC ground snaps probe from their feet, and `climbable` proxies feed `ClimbSystem`.
* **Deviation:** the static world uses three's bundled `Octree` + `Capsule`
  (`three/examples/jsm/math`) instead of `three-mesh-bvh`, so there is no new
  dependency. Swap it in later if query cost grows.
  * Grounded locomotion on the world path: snap-down, moving along the slope
    plane, no upward launch from walkable push-outs, a critically damped visual
    and camera step offset (both directions), and coyote-time grounded state for
    animation. `maxStepHeight` is 0.45 m. Foot IK sits on top of this
    (`docs/FOOT_IK.md`).
* **Not done yet:**
  * The full `KinematicCharacterController` (sweep-based step-up).
  * Dynamic shapes, volumes (water/sand), and the debug Environment tab.
  * `npm run env:validate`, and the camera on `CollisionWorld`.

The legacy heightmap path still runs for GLBs without `ic_*` proxies.

**Decisions (designer):**

* **One GLB** per level, with hidden collision proxies inside it. There is no
  separate `*_col.glb`.
* **Stairs use step-offset on the real treads everywhere.** There are no ramp
  proxies.
* **Everything goes into the BVH**, including open terrain. The heightmap is
  retired.

This plan covers two things:

* A **collision runtime** that handles stairs, walls, interiors, trees and
  overhangs.
* An **environment pipeline** in which every piece of world geometry is a
  typed, parametric **building block**. Each block carries its collision and
  gameplay identity from Blender through to the runtime, so the game always
  knows *what* the player is touching.

Related: `docs/ARCHITECTURE_REVIEW.md` §1 (first diagnosis and the stop-gap
mitigations), `docs/SCALING_ARCHITECTURE.md` §6, `docs/ABILITY_SYSTEM.md` §9
(field interactables).

---

## 1. Diagnosis: why it fails today

### 1.1 What is actually loaded

The runtime level is `public/models/environments/level_01.glb`, loaded by
`ObjectLoader.loadLevelModel`. `grid_01.glb` is legacy and only referenced by
`config/levels/test-level.json`. The two files share the same tree mesh
(78 624 vertices).

`level_01.glb` contains 94 nodes. Exactly **one** of them is collision:

| Node | Vertices | Role in the game today |
|---|---|---|
| `COL_Static` | 29 933 | **Everything**: ground, walls, stairs, tower floors, trees, pavilion |
| `Stairs`, `Wall.000–047`, `Column*`, `DoorFrame*`, `Pavilion`, `tree*`, `leaves*` … | — | Visual only, with no collision identity |

### 1.2 How the loader turns it into collision

1. `COL_Static` has no `ground` / `wall` / `stair` keyword in its name, so the
   **aspect-ratio heuristic** classifies it. The mesh is 58 m tall over a
   231 m footprint, so the ratio is about 0.25 and it is classified as
   **ground**.
2. All of it is baked into **one 64×64 `HeightmapCollider`**, which gives one
   height sample about every **3.6 m**.
3. `CollisionSystem.checkPointCollision` lifts any capsule sample point that
   is below `groundHeight + radius`. It then checks wall AABBs, of which there
   are none, and casts 4 cardinal rays against `landMeshes`, which contain
   only the debug climb cubes.

### 1.3 Symptom → cause

| Symptom you see | Cause |
|---|---|
| **Invisible walls** in open space | A wall or trunk 0.3 m thick is stored as a 3.6 m-wide ramp, because bilinear interpolation smears its height. `applyWallBlocking` reads the ramp as too steep and blocks the player up to about 1.8 m before the real wall. |
| **Walls sometimes pass through** | A wall thinner than a cell can fall *between* samples. The heightmap never sees it, and there are no other wall colliders. |
| **Stairs don't work** | Steps of about 0.2 m are averaged over 3.6 m cells. The result is either a smooth ramp at the wrong place or a cliff of more than 0.7 m that counts as a wall. |
| **Can't enter interiors / tower floors** | A heightmap stores one height per XZ cell, which is the *roof*. Lower floors and doorways don't exist for the solver. |
| **Walking on tree canopies** | The canopy top is the highest upward-facing hit in the cell. |
| **Walls only pushed along X/Z** | Wall AABBs and the 4 cardinal rays cannot represent diagonal walls. A rotated wall's AABB is much larger than the wall itself. |
| **"Walkable" stairs = one block** | `registerWallMeshes(…, walkable=true)` uses `box.max.y` as ground across the whole footprint, so the top step is everywhere. |

> **Conclusion:** no amount of tuning fixes this. A *single height per XZ
> column* cannot represent architecture, and the pipeline has no way to say
> what a surface *is*. Both the collision representation and the authoring
> contract need to change.

### 1.4 Other structural issues found

* **Four parallel collision registries**, each with its own query rules:
  heightmaps, `landMeshes` (raycast), `wallColliders` (AABBs) and
  `ClimbSystem` volumes (AABBs).
* **The ocean floor `-2.0` is hard-coded** in `CollisionSystem` and duplicated
  in `main.ts` (`OCEAN_LEVEL`).
* **The ground cache** is keyed on a 10 cm grid with a 500 ms TTL. It goes
  stale when dynamic colliders change, and those changes call `clear()` on the
  whole cache.
* **NPCs** use `getGroundHeight` snapping without walls (`NPCAISystem`), so
  they will diverge from the player.
* **Camera collision** has its own separate mesh list
  (`cameraManager.addCollisionMeshes`).
* **Water** is detected by a name regex (`WATER_NAME_PATTERN`). There is no
  volume metadata.
* **GLB bloat:** the scene `extras` carry about 4 KB of unrelated Blender
  add-on state (blenderkit, skinify, sverchok…). Exporting with custom
  properties enabled is good, but this noise should be filtered out.
* **A starting point already exists:** `COL_Static` carries glTF extras
  `{"collision": {"type": "mesh", "static": true, "source": "Land Elements"}}`.
  The authoring side can already attach typed metadata, but the loader ignores
  it.

---

## 2. Target architecture

```
 BLENDER (authoring)                       RUNTIME (Three.js)
 ───────────────────                       ──────────────────
 Building-block kit  ─┐                    EnvironmentLoader
 (parametric pieces)  │  ic_* custom       ├─ reads node extras → EnvElement
 Terrain sculpt       ├─ properties ──GLB─►├─ validates contract (fail loudly)
 Placed props         │  + collision       ├─ builds visual meshes
 Volumes (water…)    ─┘  proxies            └─ feeds CollisionWorld
        │                                          │
  ic_env_tools.py                          CollisionWorld (single registry)
  (tag · proxy · validate · export)        ├─ static BVH (three-mesh-bvh)
        │                                  ├─ dynamic shapes (OBB/capsule/BVH)
  npm run env:validate (CI)                ├─ terrain (same BVH, chunked per region)
                                           ├─ volumes (water/sand/trigger)
                                           └─ queries return EnvElement
                                                   │
                                    KinematicCharacterController
                                    (player + NPCs share it)
```

### 2.1 Core idea: an `EnvElement` behind every hit

Every collider belongs to an **`EnvElement`**, a lightweight runtime record:

```ts
interface EnvElement {
  id: string                 // stable, authored (ic_id) or derived from node name
  kind: EnvKind              // what it is (taxonomy below)
  shape: CollisionShape      // how it collides
  surface: SurfaceMaterial   // what it is made of
  tags: ReadonlySet<EnvTag>  // what gameplay can do with it
  object3d?: THREE.Object3D  // the visual node, if any
  data?: Record<string, unknown> // block parameters (step count, rise, …)
}
```

Every query (sweep, ground probe, raycast, overlap) returns the element it
hit. That answers "what is the player interacting with?" for:

* footstep sounds
* swim and sand states
* climb and push animations
* field abilities (Frost → `puddle`, Sand → `sand`, Lash → `lash-anchor`)
* the HUD hint
* the debug inspector

### 2.2 Building-block taxonomy (`EnvKind`)

| Family | Kinds | Default shape | Walkable | Notes |
|---|---|---|---|---|
| **Ground** | `terrain`, `floor`, `platform`, `roof` | `mesh` | yes, if the slope is ≤ max | Terrain is in the BVH like everything else |
| **Vertical change** | `stair`, `ramp`, `ladder` | `stair` → treads (see 2.4) · `ramp` → mesh · `ladder` → box + volume | stair / ramp yes | Stairs carry `rise`, `run`, `steps` |
| **Blockers** | `wall`, `fence`, `pillar`, `rock`, `prop` | `box` (oriented) / `convex` / `mesh` | top only, if flat | Default ledge tag on tops at a climbable height |
| **Vegetation** | `trunk`, `canopy`, `foliage` | `trunk` → capsule/cylinder · `canopy` / `foliage` → `none` | no | Canopies are visual only by contract |
| **Openings** | `door`, `window`, `arch` | `box` / `mesh` | — | Doors can be dynamic (open / closed) |
| **Volumes** | `water`, `sand`, `trigger`, `killzone`, `camera-block`, `nav-block` | `box` / `mesh` volume | — | Overlap only, never solid |
| **Interactive** | any `FieldInteractable` kind | from the interactable spec | per state | Already a state machine. It registers through the same API. |

### 2.3 Surface materials and tags

* `SurfaceMaterial`: `grass · dirt · sand · stone · wood · metal · water ·
  ice · foliage`. These drive footsteps, particles, friction and ability
  reactions.
* `EnvTag` (open set):
  * `climbable` (ledge grab), `pushable`, `walkable-top`, `no-camera` (camera
    ignores it)
  * `blocks-camera`, `blocks-npc`, `blocks-player`
  * `burnable`, `freezable`, `diggable`, `hidden` (Reveal), `lash-anchor`,
    `teleport-pad`

  The ability tags mirror `FieldInteractables` verbs. A static wall can be
  `burnable` without being a full interactable.

### 2.4 Shapes (`CollisionShape`)

| Shape | Use | Runtime |
|---|---|---|
| `mesh` | Architecture, terrain detail, interiors | `three-mesh-bvh` `MeshBVH`, capsule `shapecast` |
| `box` | Walls, crates, simple blockers | **Oriented** box (OBB) from the node's world transform, not an AABB |
| `capsule` / `cylinder` | Trunks, pillars, posts | Analytic |
| `convex` | Rocks, props | Hull, generated in Blender |
| `stair` | Stairs | **Real tread geometry** in the BVH, climbed by step-offset (`maxStepHeight` ≥ the authored `rise`). Parameters are stored, and the validator checks `rise ≤ maxStepHeight`. |
| `none` | Canopies, foliage, decals | Not registered |

Stairs use **step-offset on the real treads** (designer decision). The
controller needs three things to keep this smooth:

1. **Camera / visual smoothing (done).** The capsule snaps up and down each
   tread. The mesh and the camera follow through a critically damped offset
   (`stepSmoothTime`, 0.1 s), so the view doesn't jitter. Foot IK puts the feet
   on the real treads while the body glides.
2. **Snap-down (done)** when descending, within `maxStepHeight +
   snapDistanceExtra + speed·dt·tan 60°`, so the character doesn't go airborne
   between treads.
3. **Authoring rule:** `rise` must be ≤ `maxStepHeight` (0.45 m, the same as
   `MAX_STEP` in `ic_colliders/validate.py`). The validator enforces this.

### 2.5 `CollisionWorld`: one registry, one query API

Replaces the four registries:

```ts
class CollisionWorld {
  addStatic(element: EnvElement, geometry: THREE.BufferGeometry | ShapeParams): void
  addDynamic(element: EnvElement, shape: ShapeParams): DynamicHandle  // move / remove
  addVolume(element: EnvElement, shape: ShapeParams): void

  /** Highest walkable surface at or below `fromY` (multi-floor aware). */
  probeGround(x: number, z: number, fromY: number, maxDrop?: number): GroundHit | null
  /** Swept capsule; returns the first contact + slide data. */
  sweepCapsule(capsule: Capsule, motion: THREE.Vector3): SweepHit | null
  /** Depenetrate a capsule from all solids it overlaps. */
  resolveCapsule(capsule: Capsule): ResolveResult
  raycast(origin, dir, maxDist, filter?): RayHit | null
  overlapVolumes(point | capsule): EnvElement[]   // water, sand, triggers…
}

interface GroundHit { y: number; normal: THREE.Vector3; element: EnvElement; walkable: boolean }
```

Key rule: **ground is probed from the character's feet + `maxStepHeight`
downward**, never from the sky. This alone makes interiors, tower floors,
doorways and arches work.

* **Static** solids are merged per GLB into one BVH, with a per-triangle
  element index so a hit maps back to its `EnvElement`. Expected cost for about
  30k triangles: < 0.1 ms per capsule query.
* **Dynamic** shapes (pushed blocks, frozen pillars, grown vines, doors) are a
  small list of OBBs, capsules and per-object BVHs. `FieldInteractables` moves
  to `addDynamic` instead of `registerWallCollider` and `ClimbSystem.addBox`.
* **Volumes** replace the water name regex and the Sand-ability
  `isOnSand` checks.
* **No global ground cache.** BVH queries are cheap enough. If a cache is
  needed later, invalidate it per region.

### 2.6 `KinematicCharacterController`, shared by player and NPCs

A standard *collide-and-slide* loop:

1. Apply gravity and input to get the desired motion.
2. **Step up:** lift the capsule by `maxStepHeight`, sweep horizontally, then
   sweep down.
3. **Slide:** up to 3 iterations, projecting the remaining motion onto contact
   planes. Hitting a wall slides along it. An almost head-on hit triggers the
   existing push animation.
4. **Snap down:** probe ground within `snapDistance` to stick to ramps and
   stairs going down.
5. **Walkability** comes from the contact normal:
   `normal.y ≥ cos(maxSlopeDeg)`. Steeper surfaces count as walls, and the
   character slides off them.
6. **Report** `grounded`, `groundElement`, `wallElement` and
   `overlappingVolumes`.

`PlayerController` keeps input, animation and ability modifiers (speed,
gravity, sink and hover hook into the controller config). The removed
workarounds are `applyWallBlocking`, `isSideStepUp`, the 7-point capsule
sampling and the per-frame `getGroundHeight` snapping.

NPCs use the same controller, with a cheaper LOD (ground probe only) beyond a
distance threshold.

`ClimbSystem` derives ledges from elements tagged `climbable` (wall and
platform tops within climb height). It no longer needs its own AABB list.

---

## 3. Environment pipeline

### 3.1 Authoring contract (Blender)

Each exported object carries **custom properties**, exported as glTF
`extras` (the project already exports custom props). The loader reads them
from `object.userData`:

| Property | Type | Example | Required |
|---|---|---|---|
| `ic_kind` | enum (`EnvKind`) | `wall` | yes (or inferred from the collection) |
| `ic_shape` | enum | `box` | no (default per kind) |
| `ic_surface` | enum | `stone` | no (default per kind) |
| `ic_tags` | comma list | `climbable,burnable` | no |
| `ic_id` | string | `tower_floor_2` | no (needed for scripting / save) |
| `ic_params` | JSON string | `{"steps":12,"rise":0.18,"run":0.3}` | for parametric blocks |
| `ic_collider` | object name | `COL_tower_stairs` | if the visual uses a separate proxy |

**Collections as defaults.** An object inside a Blender collection named
`IC_Wall`, `IC_Floor`, `IC_Stair`, `IC_Trunk`, `IC_Water`, … inherits
`ic_kind` from it. Designers can drop pieces into a collection without
tagging each object.

**Name prefixes** (`COL_`, `VOL_`) stay as a *fallback*, so legacy files
still load. The aspect-ratio heuristic is **removed**: an untyped collision
mesh is reported as a validation error instead of being guessed.

**Visual vs collision.** Two options per block:

1. **Self-colliding:** the visual mesh *is* the collider (`ic_shape: mesh`).
   Fine for simple architecture.
2. **Proxy:** a hidden `COL_*` child, or a mesh referenced by `ic_collider`,
   provides the shape. Use this for trees (trunk capsule), simplified stair
   treads and detailed props (convex). Proxies live **in the same GLB** as the
   visuals.

### 3.2 Parametric building-block kit

Instead of free-modelling collision, the level is assembled from **kit
pieces whose collision is derived from their parameters**:

| Block | Parameters | Generated collision |
|---|---|---|
| `Wall` | length, height, thickness | OBB |
| `Floor` / `Platform` | width, depth, thickness | OBB (top walkable) |
| `Stair` | steps, rise, run, width | tread boxes (step-offset) |
| `Ramp` | length, height, width | slope mesh |
| `Pillar` | radius, height | cylinder |
| `Doorway` / `Arch` | width, height, wall thickness | 3 OBBs (two jambs plus a lintel) |
| `Tree` | trunk radius, trunk height, canopy | trunk capsule; canopy `none` |
| `WaterVolume` | box / mesh | volume, `surface: water` |
| `Ledge` | length, height | OBB + `climbable` tag |

Authoring options, in order of preference:

1. **Blender Geometry Nodes assets** for each block, with exposed inputs
   (Steps, Rise, …). A small add-on writes those inputs into `ic_params` and
   generates or updates the `COL_` proxy when they change.
2. A **runtime JSON kit** (`config/levels/*.json` via the existing
   `LevelBuilder`). It is useful for greyboxing and procedural layouts, and it
   uses the same `EnvElement` factory.

Both paths end in the same `EnvElement` records, so the game cannot tell
whether a wall came from Blender or from JSON.

### 3.3 Tooling

* **`scripts/blender/environments/ic_env_tools.py`** (Blender add-on or script):
  * Tag panel: kind, surface and tags dropdowns, and collection defaults.
  * *Generate proxies*: trunk capsules from a tree's lowest vertices, an OBB
    fitted to a selection, a convex hull, and a ramp for stairs.
  * *Validate*: an untyped `COL_`, non-applied scale on a proxy, a tri-count
    budget, a `mesh` collider above N triangles, a missing `ic_id` on
    scripted elements, or a canopy that has collision.
  * *Export*: glTF with custom properties; strip the add-on noise from scene
    extras; optionally a separate `*_col.glb`.
* **`npm run env:validate`**: a Node script that reads the GLB JSON chunk
  without Three.js and checks the same contract. Run it in CI and before
  commits.
* **Runtime load report:** element counts per kind, triangles per BVH and
  validation warnings, shown in the debug editor's Environment tab.

### 3.4 Debug & inspection (Debug editor → **Environment** tab)

* Colour colliders by kind (wall red, floor green, stair yellow, volume blue,
  dynamic magenta).
* **Inspect under cursor / under player:** shows the element id, kind,
  surface, tags, params and source node.
* Live readout of the player's `groundElement`, `wallElement` and volumes.
* Toggles: show BVH bounds, show ground probe, show sweep contacts.
* Keep the existing *print config to console* functions.

---

## 4. Migration plan (phased, each phase shippable)

### Phase 1: Correct runtime collision with today's GLB (no Blender work)

Goal: fix invisible walls, stairs, wall pass-through and interiors with the
**existing** `COL_Static`.

1. Add the `three-mesh-bvh` dependency.
2. Build `CollisionWorld` with a static BVH from `COL_Static`.
3. Implement `probeGround(fromY)`, `sweepCapsule` and `resolveCapsule`.
4. Implement `KinematicCharacterController`.
5. Switch `PlayerController` to it, and remove the heightmap workarounds.
6. Keep `CollisionSystem` as a **facade** (`getGroundHeight` and friends
   delegate to `CollisionWorld`), so NPCs, abilities and console commands keep
   working unchanged.
7. Add step-up (`maxStepHeight` 0.35–0.45 m) with a smoothed visual and
   camera offset, so the raw stair treads in `COL_Static` work directly.
8. Retire `HeightmapCollider`. Open terrain goes into the BVH as well.

Acceptance:

* Walk up and down `Stairs`.
* Walk *under* the pavilion roof.
* Enter the tower and stand on each floor (y≈9.5 / 21.8 / 33.9).
* Slide along a diagonal wall.
* Touch a tree trunk without climbing it.
* No blocking in open space more than 0.1 m from geometry.

### Phase 2: `EnvElement` metadata and the authoring contract

1. Add `EnvElement`, the `EnvKind`, `SurfaceMaterial` and `EnvTag` registries,
   and the extras parser.
2. Update the loader to read `ic_*` properties, collection defaults and prefix
   fallbacks; remove the aspect-ratio classifier; turn validation failures
   into a report.
3. Map triangles to elements. Queries return elements.
4. Use the results: surface-based footsteps, water and sand volumes instead of
   the regex, and climb ledges from tags.
5. Add the debug editor Environment tab, and `npm run env:validate`.

### Phase 3: Re-author `level_01` with tagged blocks

1. Split `COL_Static` into ground, walls, stairs (treads), floors and trunks,
   or tag the visual meshes directly. Keep everything in one GLB.
2. Give the trees capsule trunks with collision-free canopies, and turn the
   48 `Wall.*` into OBBs.
3. Write `ic_env_tools.py` covering tagging, proxies, validation and export.
4. Remove `grid_01.glb` and `test-level.json`, or migrate them.

### Phase 4: Parametric kit and unification

1. Add Geometry Nodes block assets and parameter-driven proxies.
2. Migrate `FieldInteractables` to `addDynamic`, and `ClimbSystem` to tags.
3. Give NPCs the shared controller (with an LOD), and make camera collision
   query `CollisionWorld` (`blocks-camera`).
4. Have `WaterSystem` own sea level, and inject it into `CollisionWorld`
   (removing `-2.0`).
5. Use `LevelBuilder` JSON blocks through the same factory.

### Test strategy (all phases)

* **Collision probe tests** (Vitest or a Node script): load the GLB, build the
  BVH, and assert ground heights and blockers at a list of *golden points*
  (stairs base and top, each tower floor, wall faces, under the pavilion).
* **Scripted walk test** (Playwright, like the control smoke tests): drive
  WASD along predefined routes and assert the final positions.
* **Validator** on every GLB in `public/models/environments/`.

---

## 5. Risks & decisions

| Topic | Decision / mitigation |
|---|---|
| New dependency | `three-mesh-bvh` is MIT, widely used, and matched to Three r176. It is the only new runtime dependency. |
| Performance | Static BVH build for about 30k triangles takes about 20–40 ms at load. Queries take < 0.1 ms. Very large future terrain gets split into BVH chunks per region instead of a heightmap. |
| Behaviour drift during migration | The `CollisionSystem` facade keeps the old API. Golden-point tests guard the regressions. |
| Authoring overhead | Collection defaults and the add-on keep tagging to a few clicks. Validation catches what is missed. |
| Stairs feel | Step-offset on the real treads, with visual and camera smoothing and snap-down. The validator enforces `rise ≤ maxStepHeight`. |
| Legacy files | Prefix fallback plus validation warnings, never silent guesses. |

---

## 6. Resolved questions

| Question | Decision |
|---|---|
| One GLB, or visual + `*_col.glb`? | One GLB with hidden proxies |
| Stairs: ramp proxies or step-offset? | Step-offset on real treads everywhere |
| Terrain: heightmap or BVH? | Everything in the BVH |
| Kit authoring: Geometry Nodes or JSON first? | Open. Decide at Phase 4. |
