// ============================================================================
// Character Fragment Shader — Wind-Waker-style cel-shaded with per-object lighting
// Includes the common lighting chunk only for shadows, the hemisphere ambient
// and the pooled local lights; the key-light model below is its own.
// Designed for bright, readable characters that pop against any background.
//
// Lighting model:
//   • 1-2 dominant lights selected per object (JS-side, pushed via uniforms)
//   • Character-space rim/back light for silhouette definition
//   • Independent ambient & brightness boost (artist-controlled)
//   • Banded cel-shaded diffuse + hard specular highlight
//   • Fresnel outline (dark edge)
// ============================================================================

#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    varying vec4 vDirectionalShadowCoord[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    varying vec4 vSpotLightShadowCoord[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif

#include ./common/lighting-fragment.glsl

// 1 when the primary light is the sun (its shadow map applies), else 0
uniform float uLightIsSun;

// ---- primary dominant light ----
uniform vec3  uLightDir;          // world-space direction (normalised)
uniform vec3  uLightColor;        // colour of the dominant light
uniform float uLightIntensity;    // intensity multiplier

// ---- secondary light (optional, intensity 0 = off) ----
uniform vec3  uLight2Dir;
uniform vec3  uLight2Color;
uniform float uLight2Intensity;

// ---- character colour & shading ----
uniform vec3  uModelColor;
uniform float uAmbient;           // ambient brightness   [0–1]  default 0.55
uniform float uBrightBoost;       // additive emissive lift       default 0.18
uniform float uBands;             // number of toon bands          default 3.0

// ---- rim light (character-space, follows the character) ----
uniform vec3  uRimColor;          // rim/back-light colour         default (1,1,1)
uniform float uRimStrength;       // rim intensity                 default 0.45
uniform float uRimPower;          // rim exponent (sharpness)      default 2.5

// ---- specular ----
uniform float uSpecStrength;      // specular highlight intensity  default 0.15
uniform float uSpecPower;         // specular exponent             default 32.0

// ---- outline (dark Fresnel edge) ----
uniform float uOutlineWidth;      // outline thickness     [0–1]  default 0.38
uniform vec3  uOutlineColor;      // outline colour                default (0.08,0.06,0.12)

varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec3 vViewPosition;
varying vec2 vUv;

// ---- helpers ----
float celDiffuse(vec3 N, vec3 L, float ambient, float bands, float lit) {
  float NdotL   = dot(N, L) * 0.5 + 0.5;      // half-lambert [0,1]
  float stepped = floor(NdotL * bands) / bands;
  return mix(ambient, 1.0, stepped * lit);
}

void main() {
  vec3 N = normalize(vNormal);                         // world space
  vec3 V = normalize(cameraPosition - vWorldPosition); // toward camera
  vec3 L1 = normalize(uLightDir);

  float shadow = 1.0;
  #ifdef USE_SHADOWMAP
    shadow = mix(1.0, calculateShadows(), uLightIsSun);
  #endif

  // ==== PRIMARY LIGHT (cel-shaded diffuse, shadowed) ====
  float diff1  = celDiffuse(N, L1, uAmbient, max(uBands, 1.0), step(0.5, shadow));
  vec3 litColor = uModelColor * diff1 * uLightColor * uLightIntensity;

  // ==== SKY AMBIENT + LOCAL LIGHTS (lanterns) ====
  litColor += uModelColor * (icHemiAmbient(N) * 0.6 + icLocalLights(vWorldPosition, N));

  // ==== SECONDARY LIGHT (same treatment, additive) ====
  if (uLight2Intensity > 0.001) {
    vec3 L2    = normalize(uLight2Dir);
    float diff2 = celDiffuse(N, L2, 0.0, max(uBands, 1.0), 1.0);
    litColor   += uModelColor * diff2 * uLight2Color * uLight2Intensity;
  }

  // ==== SPECULAR HIGHLIGHT (hard band, primary light only) ====
  vec3  H        = normalize(L1 + V);
  float spec     = pow(max(dot(N, H), 0.0), uSpecPower);
  float specBand = step(0.5, spec);
  litColor      += uLightColor * uSpecStrength * specBand * step(0.5, shadow);

  // ==== BRIGHTNESS BOOST (emissive-style lift) ====
  litColor += uModelColor * uBrightBoost;

  // ==== RIM / BACK LIGHT (character-space) ====
  float rim = 1.0 - max(dot(N, V), 0.0);       // 0 = facing camera, 1 = silhouette
  rim = pow(rim, uRimPower);
  // Dims with the dominant light so characters don't glow white at night
  litColor += uRimColor * rim * uRimStrength * clamp(uLightIntensity, 0.3, 1.0);

  // ==== OUTLINE (dark Fresnel edge, painted over rim) ====
  float edge    = 1.0 - max(dot(N, V), 0.0);
  float outline = smoothstep(1.0 - uOutlineWidth, 1.0, edge);
  litColor      = mix(litColor, uOutlineColor, outline);

  // ==== AERIAL PERSPECTIVE (distance → neutral grey, lighting-fragment.glsl) ====
  litColor = applyAerial(litColor, vWorldPosition);

  gl_FragColor = vec4(litColor, 1.0);
}
