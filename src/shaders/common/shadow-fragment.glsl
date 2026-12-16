// Common shadow-receiving fragment code (sun + spotlight shadow maps).
// Included by lighting-fragment.glsl and used on its own by the ocean shader.
// The including shader must declare the vDirectionalShadowCoord /
// vSpotLightShadowCoord varyings (with #if guards) BEFORE this chunk.

// Shadow map uniforms (injected by Three.js when receiveShadow=true)
#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    uniform sampler2D directionalShadowMap[NUM_DIR_LIGHT_SHADOWS];
    struct DirectionalLightShadow {
      float shadowIntensity;
      float shadowBias;
      float shadowNormalBias;
      float shadowRadius;
      vec2 shadowMapSize;
    };
    uniform DirectionalLightShadow directionalLightShadows[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    uniform sampler2D spotShadowMap[NUM_SPOT_LIGHT_SHADOWS];
    struct SpotLightShadow {
      float shadowIntensity;
      float shadowBias;
      float shadowNormalBias;
      float shadowRadius;
      vec2 shadowMapSize;
    };
    uniform SpotLightShadow spotLightShadows[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif

// === SHADOW FUNCTIONS ===

// three's RGBA depth packing (packing.glsl unpackRGBAToDepth), inlined so this
// chunk does not depend on #include <packing>.
float icUnpackDepth(vec4 v) {
  const float UnpackDownscale = 255. / 256.;
  const vec4 PackFactors = vec4(1.0, 256.0, 256.0 * 256.0, 256.0 * 256.0 * 256.0);
  const vec4 UnpackFactors4 = vec4(UnpackDownscale / PackFactors.rgb, 1.0 / PackFactors.a);
  return dot(v, UnpackFactors4);
}

float icShadowTap(sampler2D map, vec2 uv, float depth) {
  return step(depth, icUnpackDepth(texture2D(map, uv)));
}

// Shadow test with a 2x2 bilinear-weighted PCF (4 taps).
// shadowCoord comes from three's shadow matrix, which already maps to [0,1].
float icShadow(sampler2D map, vec4 shadowCoord, vec2 mapSize, float bias) {
  vec3 c = shadowCoord.xyz / shadowCoord.w;
  if (c.z > 1.0 || c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0) return 1.0;
  float depth = c.z + bias;
  vec2 texel = 1.0 / mapSize;
  vec2 f = fract(c.xy * mapSize + 0.5);
  vec2 base = (floor(c.xy * mapSize + 0.5) - 0.5) * texel;
  float a = icShadowTap(map, base, depth);
  float b = icShadowTap(map, base + vec2(texel.x, 0.0), depth);
  float d = icShadowTap(map, base + vec2(0.0, texel.y), depth);
  float e = icShadowTap(map, base + texel, depth);
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

// 0 = sun shadows apply, 1 = ignored (sun below the horizon). Shared through
// SCENE_LIGHT_UNIFORMS and written by main.ts updateShadowFollow. The sun shadow
// map is frozen at night (autoUpdate off), so without this gate the last
// daylight shadows would stay painted on the ground under the night spotlight.
// Materials that don't bind it read 0 = shadows on.
uniform float uSunShadowOff;

// Sun (directional) shadow only; 1.0 = lit.
float calculateSunShadow() {
  float s = 1.0;
  #ifdef USE_SHADOWMAP
    #if NUM_DIR_LIGHT_SHADOWS > 0
      s = icShadow(directionalShadowMap[0], vDirectionalShadowCoord[0],
        directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowBias - 0.0005);
      s = mix(s, 1.0, clamp(uSunShadowOff, 0.0, 1.0));
    #endif
  #endif
  return s;
}

// Player spotlight shadow only; 1.0 = lit.
float calculateSpotShadow() {
  float s = 1.0;
  #ifdef USE_SHADOWMAP
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      s = icShadow(spotShadowMap[0], vSpotLightShadowCoord[0],
        spotLightShadows[0].shadowMapSize, spotLightShadows[0].shadowBias - 0.0005);
    #endif
  #endif
  return s;
}

// Combined shadow (sun and spotlight). Reads the varyings declared by the
// including shader (vDirectionalShadowCoord / vSpotLightShadowCoord, #if-guarded,
// BEFORE this file is included). Each light should be shadowed only by its own
// map: applyLighting() does that; this min() is for single-light callers.
float calculateShadows() {
  return min(calculateSunShadow(), calculateSpotShadow());
}
