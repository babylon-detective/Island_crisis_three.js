// Common lighting and shadow vertex shader code
// Reusable across all materials that need shadow receiving

// Shadow map matrices (populated by Three.js when lights:true + shadow casting lights).
// three r176 names: directionalShadowMatrix (sun) and spotLightMatrix (spot shadow
// coords share the spot-light-coords array; shadowed spots come first).
#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    uniform mat4 directionalShadowMatrix[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    uniform mat4 spotLightMatrix[NUM_SPOT_LIGHT_COORDS];
  #endif
#endif

// NOTE: callers compute shadow coords inline using the guarded varying/uniform
// blocks (vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * worldPos,
// vSpotLightShadowCoord[0] = spotLightMatrix[0] * worldPos) to avoid
// zero-length array parameters when a light type has no shadows.
