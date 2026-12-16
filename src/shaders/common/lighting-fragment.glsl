// Common lighting and shadow fragment shader code
// Reusable across all materials that need sun and spotlight lighting with shadow receiving

// === UNIFORMS ===
// These must be defined in the parent shader
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uSpotlightPosition;
uniform vec3 uSpotlightDirection;
uniform vec3 uSpotlightColor;
uniform float uSpotlightIntensity;
uniform float uSpotlightAngle;
uniform float uSpotlightPenumbra;
uniform float uSpotlightDistance;

// Sky / ground ambient (hemisphere) and pooled local lights (LocalLightSystem).
// Shared by reference from SceneLighting.ts (SCENE_LIGHT_UNIFORMS).
uniform vec3 uSkyAmbient;
uniform vec3 uGroundAmbient;
uniform vec4 uLocalLightPos[4];    // xyz = world position, w = range (0 = off)
uniform vec4 uLocalLightColor[4];  // rgb = colour * intensity

// Aerial perspective (SCENE_LIGHT_UNIFORMS, main.ts updateAmbient): with distance
// colours lose saturation and their values compress toward a neutral grey, so far
// objects read as grey silhouettes with a hint of colour, never lighter / bluer.
uniform vec3 uAerialColor;    // neutral haze grey (follows time of day)
uniform vec4 uAerialParams;   // x = near, y = far, z = keep saturation, w = strength
uniform float uAerialHaze;    // how much the far end melts into uAerialColor

// Toon/cel shading controls (optional, defaults provided)
#ifndef TOON_LEVELS
  #define TOON_LEVELS 3.0  // Number of distinct lighting bands
#endif
#ifndef TOON_ENABLED
  #define TOON_ENABLED 0  // Set to 1 to enable toon shading
#endif
#ifndef RIM_STRENGTH_MULTIPLIER
  #define RIM_STRENGTH_MULTIPLIER 1.0  // Increase for more pronounced edges
#endif

#include ./shadow-fragment.glsl

// === TOON/CEL SHADING ===

// Quantize lighting into discrete bands for toon shading effect
float quantizeLighting(float lighting, float levels) {
  return floor(lighting * levels) / levels;
}

// === LIGHTING FUNCTIONS ===

// Hemisphere ambient: sky from above, warm bounce from below
vec3 icHemiAmbient(vec3 n) {
  return mix(uGroundAmbient, uSkyAmbient, n.y * 0.5 + 0.5);
}

// Up to 4 shadowless point lights (indoor lanterns), smooth windowed falloff
vec3 icLocalLights(vec3 worldPosition, vec3 n) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 lp = uLocalLightPos[i];
    if (lp.w <= 0.0) continue;
    vec3 d = lp.xyz - worldPosition;
    float dist = length(d);
    float win = clamp(1.0 - pow(dist / lp.w, 4.0), 0.0, 1.0);
    float att = win * win / (dist * dist + 1.0);
    float ndl = max(dot(n, d / max(dist, 1e-4)), 0.0) * 0.8 + 0.2; // soft wrap
    sum += uLocalLightColor[i].rgb * att * ndl;
  }
  return sum;
}

// Calculate spotlight contribution
float calculateSpotlight(vec3 worldPosition, vec3 normal) {
  // Calculate direction from fragment to spotlight
  vec3 spotlightToFragment = worldPosition - uSpotlightPosition;
  float distanceToSpotlight = length(spotlightToFragment);
  vec3 spotlightDir = normalize(spotlightToFragment);
  
  // Calculate angle between spotlight direction and fragment direction
  float spotlightDot = dot(normalize(uSpotlightDirection), spotlightDir);
  // three.js semantics: penumbra is the fraction of the cone that fades
  float spotlightCutoff = cos(uSpotlightAngle * (1.0 - clamp(uSpotlightPenumbra, 0.0, 1.0)));
  float spotlightOuterCutoff = cos(uSpotlightAngle);
  
  // Smooth falloff at spotlight edges
  float spotlightEffect = smoothstep(spotlightOuterCutoff, spotlightCutoff, spotlightDot);
  
  // Distance attenuation (quadratic window, like a physical light)
  float atten1 = clamp(1.0 - distanceToSpotlight / max(uSpotlightDistance, 1e-3), 0.0, 1.0);
  float attenuation = atten1 * atten1;
  
  // Calculate spotlight contribution
  float spotlightNdotL = max(dot(normal, -spotlightDir), 0.0);
  float spotlightContribution = spotlightEffect * attenuation * spotlightNdotL * uSpotlightIntensity;
  
  return spotlightContribution;
}

// Calculate rim lighting
float calculateRimLighting(vec3 viewPosition, vec3 normal) {
  vec3 viewDirection = normalize(cameraPosition - viewPosition);
  float rim = 1.0 - max(dot(viewDirection, normal), 0.0);
  rim = smoothstep(0.5, 1.0, rim); // More pronounced edge detection
  return rim * RIM_STRENGTH_MULTIPLIER;
}

// Aerial perspective: distance desaturates and flattens values toward a neutral
// grey (not toward white / sky blue). Near objects keep their full value range.
vec3 applyAerial(vec3 color, vec3 worldPosition) {
  float d = distance(worldPosition, cameraPosition);
  float k = smoothstep(uAerialParams.x, max(uAerialParams.y, uAerialParams.x + 1.0), d);
  if (k <= 0.0) return color;
  float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
  vec3 grey = mix(vec3(lum), color, uAerialParams.z);          // keep a hint of colour
  float flatLum = mix(lum, dot(uAerialColor, vec3(0.2126, 0.7152, 0.0722)), 0.5);
  vec3 flattened = grey * (flatLum / max(lum, 1e-4));            // compress the value range
  color = mix(color, flattened, k * uAerialParams.w);
  return mix(color, uAerialColor, k * k * uAerialHaze);          // far end melts into the haze
}

// Main lighting function - applies sun, spotlight, shadows, rim lighting, and fog
vec3 applyLighting(
  vec3 baseColor, 
  vec3 normal, 
  vec3 viewPosition, 
  vec3 worldPosition,
  float shadow
) {
  normal = normalize(normal);
  
  // === SUN LIGHTING ===
  vec3 lightDirection = normalize(uSunDirection);
  float sunDot = max(dot(normal, lightDirection), 0.0);
  
  float sunElevation = lightDirection.y;

  // Each light is shadowed only by its own map. `shadow` (the caller's combined
  // value) is kept in the signature for compatibility; the sun term uses the
  // sun map (gated off at night) and the spotlight uses only the spot map.
  float sunShadow = calculateSunShadow();
  float sunLighting = sunDot * 0.8 * sunShadow;
  #if TOON_ENABLED > 0
    sunLighting = quantizeLighting(sunLighting, TOON_LEVELS);
  #endif

  // === SPOTLIGHT LIGHTING ===
  float spotlightContribution = min(calculateSpotlight(worldPosition, normal), 1.2);
  #ifdef USE_SHADOWMAP
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      spotlightContribution *= calculateSpotShadow();
    #endif
  #endif

  // === COLOR AND LIGHTING ===
  // Light color changes from night (blue) to day (sun color)
  vec3 lightColor = mix(vec3(0.2, 0.3, 0.6), uSunColor, max(0.0, sunElevation) * uSunIntensity);
  lightColor = mix(lightColor, uSpotlightColor, clamp(spotlightContribution * 0.5, 0.0, 1.0));

  vec3 direct = lightColor * (sunLighting + spotlightContribution * 0.8);
  vec3 ambient = icHemiAmbient(normal);
  vec3 local = icLocalLights(worldPosition, normal);
  vec3 finalColor = baseColor * (direct + ambient + local);

  // === RIM LIGHTING ===
  float rim = calculateRimLighting(viewPosition, normal);
  
  // Rim strength varies with sun elevation
  float rimStrength = mix(0.05, 0.18, max(0.0, sunElevation)) * uSunIntensity;
  finalColor += rim * baseColor * rimStrength;
  
  // === ATMOSPHERIC FOG ===
  finalColor = applyAerial(finalColor, worldPosition);
  
  return finalColor;
}
