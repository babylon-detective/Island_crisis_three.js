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
  float spotlightCutoff = cos(uSpotlightAngle);
  float spotlightOuterCutoff = cos(uSpotlightAngle + uSpotlightPenumbra);
  
  // Smooth falloff at spotlight edges
  float spotlightEffect = smoothstep(spotlightOuterCutoff, spotlightCutoff, spotlightDot);
  
  // Distance attenuation
  float attenuation = 1.0 - smoothstep(0.0, uSpotlightDistance, distanceToSpotlight);
  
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

// Apply atmospheric distance fog
vec3 applyFog(vec3 color, vec3 viewPosition, float sunElevation) {
  float distance = length(viewPosition - cameraPosition);
  float fogFactor = smoothstep(200.0, 800.0, distance);
  
  // Fog color changes from night (dark blue) to day (light blue)
  vec3 dayFogColor = vec3(0.8, 0.9, 1.0);
  vec3 nightFogColor = vec3(0.1, 0.2, 0.4);
  vec3 fogColor = mix(nightFogColor, dayFogColor, max(0.0, sunElevation));
  
  return mix(color, fogColor, fogFactor * 0.3);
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

  // Apply shadow to sun lighting
  float sunLighting = sunDot * 0.8 * shadow;
  #if TOON_ENABLED > 0
    sunLighting = quantizeLighting(sunLighting, TOON_LEVELS);
  #endif

  // === SPOTLIGHT LIGHTING ===
  float spotlightContribution = calculateSpotlight(worldPosition, normal);
  #ifdef USE_SHADOWMAP
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      spotlightContribution *= shadow;
    #endif
  #endif

  // === COLOR AND LIGHTING ===
  // Light color changes from night (blue) to day (sun color)
  vec3 lightColor = mix(vec3(0.2, 0.3, 0.6), uSunColor, max(0.0, sunElevation) * uSunIntensity);
  lightColor = mix(lightColor, uSpotlightColor, spotlightContribution * 0.5);

  vec3 direct = lightColor * (sunLighting + spotlightContribution * 0.8);
  vec3 ambient = icHemiAmbient(normal);
  vec3 local = icLocalLights(worldPosition, normal);
  vec3 finalColor = baseColor * (direct + ambient + local);

  // === RIM LIGHTING ===
  float rim = calculateRimLighting(viewPosition, normal);
  
  // Rim strength varies with sun elevation
  float rimStrength = mix(0.1, 0.3, max(0.0, sunElevation)) * uSunIntensity;
  finalColor += rim * baseColor * rimStrength;
  
  // === ATMOSPHERIC FOG ===
  finalColor = applyFog(finalColor, viewPosition, sunElevation);
  
  return finalColor;
}
