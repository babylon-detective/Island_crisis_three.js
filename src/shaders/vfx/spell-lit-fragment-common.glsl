// Prepended to every solid spell fragment shader, before the scene lighting chunk
// (which needs the shadow varyings declared first).
#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    varying vec4 vDirectionalShadowCoord[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    varying vec4 vSpotLightShadowCoord[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif

varying vec3 vNormalW;
varying vec3 vWorldPosition;
varying vec3 vLocal;
varying float vTint;
