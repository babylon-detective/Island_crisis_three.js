# Indoor camera rigs

Outdoors the player has the **free field camera**. Indoors (buildings, dungeons) a **directed rig** frames the shot, and look input only nudges it. Both run inside `CameraManager`'s `thirdperson` mode, so dialogue, battle and menus return to whichever view fits where the player stands.

## Indoors or outdoors

The player is **indoors** when their feet are inside a zone of `src/config/camera-rigs.json`, and **outdoors** everywhere else. There is no third state.

```ts
cameraManager.rigs.getSpace()        // { kind: 'outdoor' } | { kind: 'indoor', spaceId, spaceLabel, spaceKind, zoneId, zoneLabel }
cameraManager.rigs.isIndoors()
cameraManager.rigs.onSpaceChange(space => …)   // every zone change; returns an unsubscribe function
```

A zone lets go 0.4 m past its edge, so doorways don't flicker.

## Behaviour

- **Look input** (mouse, right stick, touch) nudges up to 20° sideways and 10° up / down, then eases back.
- **Transitions** take 0.8 s and swing around the player. Teleports, loads and returns from dialogue / battle / menu cut instead.
- **Leaving:** the field camera takes over facing the way the rig faced.
- **Movement** is relative to the rig's settled direction, not the nudge. A direction held across a view change keeps going the same way until it is released or turned more than 35°. On the spiral it keeps following the stairs.
- **Field targeting:** `aimAt` does nothing indoors (the view stays directed).

## Files

| File | Role |
|---|---|
| `src/config/camera-rigs.json` | Spaces and their zones |
| `src/systems/camera/CameraRigTypes.ts` | Data format |
| `src/systems/camera/CameraRigs.ts` | Rig types: `TrackRig`, `SpiralRig` |
| `src/systems/camera/CameraRigSystem.ts` | Zone lookup, blending, nudge, wall pull-in, movement direction |
| `src/systems/camera/CameraRigDebug.ts` | Debug editor section and console helpers |

## Zones

Angles are map degrees: 0 = +x, 90 = −z, 180 = −x, 270 = +z. Heights are the player's feet. Where zones overlap, the highest `priority` wins.

- `shape`: `box` (`min`, `max`) or `cylinder` (`center`, `radius`, `y`).
- `rig.type: "track"` keeps one direction and follows the player.
  - `heading`: the view direction, **or** `around: { center, goalAngle }` for a room wrapped around a pillar. Each of its four sides then gets its own direction, leading the short way round to `goalAngle`.
  - `goal`: a point the framing leans toward, such as the foot of a staircase.
  - `distance`, `height`, `lookHeight`, `fov`. If a wall is close behind the player, the view turns by up to 75° to make room before pulling in.
- `rig.type: "spiral"` circles a vertical axis outside the player and aims at it.
  - `radius`: camera distance from the axis. Keep it clear of columns.
  - `slabs`: `[bottom, top]` of each floor the camera passes, measured at the stairwell's edge. `well`: half-width of the opening.

## The tower

| Zone | View |
|---|---|
| Ground floor | Leads round the pillar to the foot of the stairs (+x side) |
| Spiral stairs | From the side, aimed at the pillar. Waits at each floor slab, then passes it in 0.45 s |
| First to third floor | Leads round to the next flight (+z side) |
| Roof kiosk | Directed; the open deck outside it is outdoors |

The player is briefly hidden while the camera passes a slab, longest at the 3.5 m thick roof deck.

## Adding an interior

1. Stand in the middle of the room, look the way the camera should, and run `cameraZoneHere(8)` in the console (the number is the box size in metres).
2. Paste the printed zone into a space in `camera-rigs.json` and adjust the box to the walls.
3. Check it with `cameraZones()`, and tune the framing in the debug editor (F2): **Camera › 🏛 Indoor rigs**. Print the values and copy them back; live changes are not saved.

Console: `cameraSpace()`, `cameraZones(on)`, `cameraRigs(on)`, `cameraZoneHere(size)`.
