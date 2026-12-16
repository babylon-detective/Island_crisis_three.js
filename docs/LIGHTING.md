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

**Value range (deliberately not washed out):** `exposure` 0.85, `contrast` 1.15,
tone band `blackFloor` 0.02 / `whiteCeiling` 0.95 (the old 0.08 / 0.88 band read as a
milky veil). All are live in the debug editor's **Post FX** folder. Other brightness
budget: day sky ambient (0.26, 0.30, 0.36), `applyLighting` rim 0.05–0.18, character
`uBrightBoost` 0.08 and `uRimStrength` 0.3 (the rim dims with the dominant light at
night), god rays strength 0.6 / enclosureBoost 10.

**Night spotlight:** warm `#ffe9c4`, intensity 1.6, 14° cone, penumbra 0.5 (three.js
meaning: the fraction of the cone that fades — the custom shaders now use the same
meaning), quadratic distance falloff; in `applyLighting` its contribution is capped at
1.2 and its colour mix clamped, so the pool never blows out to white.

## Aerial perspective (distance → neutral grey)

Near objects keep their full value range (highlights, core and soft shadows). With
distance, colours **desaturate and their values compress toward a neutral grey**, so far
hills and buildings read as greyish silhouettes with a touch of colour — never lighter or
bluer.

- Shared uniforms in `SCENE_LIGHT_UNIFORMS`: `uAerialColor` (neutral grey by day
  (0.32, 0.33, 0.35), near-black blue-grey at night, set in `main.ts updateAmbient`),
  `uAerialParams` (near 25 m, far = quality-tier `fogFar`, colour kept 0.15, strength
  0.85) and `uAerialHaze` 0.35 (only the far end melts into the haze colour).
- Custom shaders: `applyAerial()` in `common/lighting-fragment.glsl` (land, sand, wood,
  concrete, climb, characters). It replaced `applyFog`, which faded toward white-blue.
- Far LOD silhouettes (`silhouette-fragment.glsl`): lit by the hemisphere ambient (dark
  at night) and fully greyed.
- Built-in materials: `installAerialFogChunk()` replaces three's `fog_fragment` with the
  same curve; `scene.fog` carries the colour and near / far. Saturation / strength / haze
  are compiled in as constants for these (near / far and colour stay live).
- Ocean haze uses the same neutral greys.
- Tune in the debug editor's **Atmosphere** folder.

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
  - The frozen map must not be sampled at night. `updateShadowFollow()` writes the shared
    `uSunShadowOff` uniform (`SCENE_LIGHT_UNIFORMS`): 0 by day, fading to 1 as the shader
    sun intensity falls below 0.15. `calculateSunShadow()` fades the sun shadow out by it.
    Without this, the last daylight tree shadows stayed painted under the night spotlight.
- **Shared shadow code**, used by the land, sand, concrete, wood, climb, character and ocean
  shaders:
  - Lives in `src/shaders/common/shadow-fragment.glsl`.
  - `icShadow()` unpacks three's RGBA depth and does a 2×2 bilinear PCF (4 taps).
  - It reads `shadowMapSize` and `shadowBias` from three's `directionalLightShadows[0]` /
    `spotLightShadows[0]`.
  - Out-of-frustum coordinates count as lit.
  - **Each light is shadowed only by its own map.** `calculateSunShadow()` (gated by
    `uSunShadowOff`) and `calculateSpotShadow()` are separate; `applyLighting()` multiplies
    the sun term by the first and the player spotlight by the second.
    `calculateShadows()` = `min()` of both, for single-light callers (characters, ocean).
- **No baked light, by design.** Everything is lit dynamically through the day/night cycle,
  so GLBs carry no lightmaps, AO, baked shadows or vertex-colour shading; textures are
  albedo / emissive masks only (`public/models/materials/`). Baked daylight would show at
  night.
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
