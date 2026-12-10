# Grounded locomotion and foot IK

The Quaternius UAL clips are authored on flat ground. Two layers adapt them to
slopes and stairs.

## 1. Grounded locomotion (`PlayerController`)

The world-collision path (`updatePhysicsWorld`) splits in two:

- **`walkWorld`** runs while grounded. It is kinematic, like engine character
  controllers. Each frame:
  1. **Footprint support** (`footprintSupport`): probe the ground at the
     capsule centre plus 4 ring points (0.6·r forward, back, left and right),
     each from `feet + maxStepHeight`. A ring sample raises the support only if
     it sits more than 4 cm above the centre's surface plane.
     - On a continuous slope the ring lies on the plane, so the centre wins and
       nothing floats.
     - At a stair riser the forward sample sees the next tread before the
       capsule reaches it. That is the **step-up**.
     - Going down, the back sample holds the capsule until its footprint clears
       the edge.
  2. **Wall pass.** The capsule is tested lifted clear of the support plane, so
     only walls, ceilings and edges taller than a step collide. Walls slide the
     velocity and drive the push animation.
  3. **Snap or leave.** If the support is within
     `snapDistance = maxStepHeight + snapDistanceExtra + speed·dt·tan 60°`
     below the feet, the capsule sits on it. Otherwise it walks off and falls.
  4. **Visual offset.** Any height change the old ground plane doesn't explain
     (steps up or down) goes into `stepSmoothOffset`. The mesh and camera ease
     it out with a critically damped spring (`stepSmoothTime`).
- **`fallWorld`** runs while airborne. It applies gravity, capsule push-out
  with slide, and landing when any footprint sample is within
  `groundCheckDistance`.

Other rules:

| Behaviour | What it does |
|---|---|
| **Coyote grounded** | `getLocomotionGrounded()` stays true for `groundGraceTime` (0.12 s) after leaving the ground, unless the player was launched. The animation FSM uses it. `isJumping` requires a real launch (auto-jump or climb), and `isFalling` requires 0.2 s of airtime and `v.y < −3`. |
| **Auto-jump at ledges only** | `isLedgeAhead` samples the ground 0.3, 0.6, 0.9 and 1.2 m ahead. It fires only for a single near-vertical drop (over 0.3 m·tan 70° between adjacent samples) right after ground within a step of the feet, with a total drop of at least `ledgeMinDrop` (1 m) or no ground. Any `stair` / `ramp` sample cancels it. There is no jump within 0.3 s of landing. Hills, stairs and bumpy ground never trigger it. |
| **Climb vs step** | `ClimbSystem.checkClimbable` ignores tops lower than `maxStepHeight`; those are stepped onto. |
| **Terrain normals** | Ground from the baked heightmap gets a central-difference normal in `CollisionSystem.getGroundHit`. |

## 2. Foot IK (`FootIKSystem`)

It runs in the main loop right after `characterAnimationSystem.update()` and
edits the sampled pose in place. The mixer rewrites the pose next frame. If the
mixer skips a frame (paused or LOD), the system restores the animated pose
first, so the IK never stacks on itself.

Per frame, for each registered character (currently the player):

1. **Weight.** IK blends in (`blendTime`) while the `isActive` callback is true.
   For the player that means locomotion-grounded, not in battle, and the FSM in
   idle / walk / run / sprint / strafe / backward / push / land.
2. **Ground probe.** `CollisionSystem.getGroundHit()` runs under each animated
   ankle and returns height, normal and collider kind. The per-foot offset is
   `ground − root plane`, clamped to `[−pelvisMaxDrop, footMaxRaise]` and
   smoothed (`footSmoothing`).
3. **Pelvis.** The `pelvis` bone drops by the lower foot's offset, smoothed
   (`pelvisSmoothing`), so that leg can reach its tread.
4. **Two-bone IK.** For `thigh → calf → foot`, the knee bends by the law of
   cosines around the animated knee-plane normal, then the thigh swings the
   ankle onto `animated ankle + offset`. Stride and knee direction come from the
   clip.
5. **Foot alignment.** Planted feet (animated sole height < `plantHeight`)
   keep their animated orientation and tilt toward the ground normal, up to
   `footAlignMaxDeg`.

The rig needs the UAL bones `pelvis`, `thigh_l/r`, `calf_l/r` and `foot_l/r`.

**Party followers.** `main.ts syncPartyFootIK()` registers every following
ally's NPC model and unregisters it on dismissal. It is active when grounded,
not swimming, not dead, not in battle, and in idle, walk or run.
`NPCSystem.smoothStep` eases each NPC's model over tread-sized height jumps,
using the same critically damped offset, so the body glides while IK plants
the feet. Height changes within the slope rate pass through unchanged.

## Tuning and debug

Debug editor → player category: `maxStepHeight`, `snapDistanceExtra`, `ledgeMinDrop`,
`stepSmoothTime`, `footIKEnabled`, `footIKPelvisMaxDrop`, `footIKPlantHeight`,
`footIKAlignMaxDeg` and `footIKPelvisSmoothing`.

Console:
- `footIKDebug(true)` shows green spheres at the ground hits and orange ones at
  the ankle targets.
- `footIK(false)` turns the IK off for an A/B comparison.
