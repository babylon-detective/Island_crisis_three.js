# Lighting: exposure, shadows, sun shafts, lanterns

How the scene is lit, and where to tune it. The tunables are in the debug editor
(`#debug`), in the **lighting** category.

## Output (RetroPostProcessingSystem)

The scene renders **linear** into the retro render target (HalfFloat, with a `DepthTexture`).
three r176 skips tone mapping and the sRGB encode for render targets, so the retro quad
does both itself, in this order:

1. Linear scene colour, plus the god-ray texture.
2. × `exposure`.
3. ACES filmic (Narkowicz fit).
4. Linear → sRGB.

Grading (contrast, saturation, quantize, dither, the accent curve) then runs in display
space. `toneMapping` off skips steps 3–4, which is useful for comparisons.
`skyConfig.exposure` only affects the direct-render fallback.

## Sun and shadows (main.ts)

- **Key light** (`keyLight`, DirectionalLight):
  - Intensity is the shader-scale sun intensity × `standardLightScale` (π), because
    three's physical lights divide by π for Lambert. This keeps the `MeshStandardMaterial`
    buildings as bright as the custom shaders.
  - The custom shaders read the unscaled `sunShaderIntensity`.
- **Shadow frustum follows the player.** `updateShadowFollow()` runs every frame:
  - The target is snapped to whole shadow texels in light space, so shadows don't shimmer.
  - The light sits 120 m toward the sun.
  - The box is ±`shadowExtent` (45 m).
  - At night `shadow.autoUpdate = false` skips the shadow pass. Toggling `castShadow`
    instead would recompile every material.
- **Shared shadow code**, used by the land, sand, concrete, wood, climb, character and ocean
  shaders:
  - Lives in `src/shaders/common/shadow-fragment.glsl`.
  - `icShadow()` unpacks three's RGBA depth and does a 2×2 bilinear PCF (4 taps).
  - It reads `shadowMapSize` and `shadowBias` from three's `directionalLightShadows[0]` /
    `spotLightShadows[0]`.
  - Out-of-frustum coordinates count as lit.
- **Every visible level mesh casts and receives.** `DistanceLODSystem` restores each
  mesh's original `castShadow` when it returns to full detail. Characters and NPCs cast,
  and receive through their own shader. The ocean receives (dimmed to 35%, not black).
- **Quality tiers** (`PerformanceMonitor.ts`):

  | Tier | Shadow map | God-ray steps |
  |---|---|---|
  | low | Basic 512 | 0 (off) |
  | medium | PCF 1024 | 12 |
  | high | PCF 1024 | 16 |
  | ultra | PCF-soft 2048 | 20 |

## Ambient

`updateAmbient()` sets three things:

- A `HemisphereLight`: sky colour above, ground bounce below. It lerps between day,
  sunset and night.
- The matching `uSkyAmbient` / `uGroundAmbient` uniforms (`SceneLighting.ts`
  `SCENE_LIGHT_UNIFORMS`).
- The fog colour.

The custom shaders use `icHemiAmbient(N)` in place of the old flat ambient level.
`ambientStrength` scales all of it.

## Sun shafts (GodRaySystem)

A ¼-resolution pass that raymarches the **sun's shadow map**. For each pixel:

1. Rebuild the view ray from the scene depth.
2. Take `steps` jittered samples (4×4 Bayer) up to `min(sceneDist, maxDistance)`.
3. Count the samples the shadow map sees as lit.
4. Weight by a height fog `exp(-heightFalloff · y)`, a Henyey-Greenstein phase
   (`anisotropy`) and the sun colour × intensity × `strength`.
5. Add the result before tone mapping.

`enclosureBoost` raises the density when most of the ray is shadowed:
`density × (1 + boost · occluded²)`. Open daylight stays a faint haze, while interiors and
the forest floor show clear beams through window lattices, arches and canopy gaps. The
pass works with the sun off-screen.

It skips the pass entirely at night, on the low tier, or when `godRayEnabled` is off.

`Tower_Screens` (the window glass) is hidden at load in `ObjectLoader` so light reaches the
tower interior. Its `COL_wall_Tower_Screens_*` colliders stay.

## Lanterns (LocalLightSystem)

**Authoring.** Lanterns are authored in Blender.
`scripts/blender/lib/ic_geo/islamic.py` provides two helpers:

- `lantern()` builds a hanging brass lantern (Gold cage, emissive `Lantern_Glow` core).
- `light_anchor()` places an Empty `LIGHT_<id>` with these custom properties, which
  export as glTF extras, so `userData` at runtime:

| property | meaning |
|---|---|
| `ic_light_color` | hex colour, e.g. `#ffb46b` |
| `ic_light_intensity` | shader-scale, about 1 for a bright lantern |
| `ic_light_range` | metres; the light reaches 0 at this distance |
| `ic_light_mode` | `always` (60% by day, 100% at night) or `night` (off by day) |

`build_tower.py` places one lantern per enclosed floor plus the roof kiosk (`Tower_Lanterns`,
no collider). `build_pavilion.py` hangs one under the dome. Re-run those, then
`sync_colliders.py` and `export_level.py` (see `scripts/blender/README.md`).

**Runtime.** `LocalLightSystem` is a fixed pool of 4 shadowless PointLights. Because the
count never changes, nothing recompiles.

- Every 6 frames the pool is reassigned to the nearest anchors within `activationRange`
  (25 m), with a 0.3 s fade and a slight flicker.
- `MeshStandardMaterial` surfaces get the PointLights.
- The custom shaders get the same slots through `uLocalLightPos` / `uLocalLightColor`
  (`icLocalLights()`, windowed inverse-square falloff).
- `lanternStrength` scales all lanterns.

## Tunables (lighting category)

`exposure`, `toneMapping`, `ambientStrength`, `standardLightScale`, `shadowExtent`,
`shadowBias`, `godRayEnabled`, `godRayDensity`, `godRayEnclosure`, `godRayMaxDistance`,
`godRaySteps`, `godRayAnisotropy`, `godRayStrength`, `lanternStrength`.

The setters are in `main.ts createLightingFacade()`, and the routing is in
`ParameterIntegration.updateLightingParameter`.
