// Prepended to every solid (scene-lit) spell vertex shader. Each one computes a
// world position + normal and hands them to spellLitOutput().
uniform float uTime;
uniform float uProgress;
uniform float uDuration;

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
varying float vTint;   // per-shader blend between uColor and uColor2

void spellLitOutput(vec3 localPosition, vec3 localNormal) {
  vec4 world = modelMatrix * vec4(localPosition, 1.0);
  vWorldPosition = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * localNormal);
  #ifdef USE_SHADOWMAP
    #if NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * world;
    #endif
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      vSpotLightShadowCoord[0] = spotLightMatrix[0] * world;
    #endif
  #endif
  gl_Position = projectionMatrix * viewMatrix * world;
}

// Rotate v around unit axis k.
vec3 spellRotate(vec3 v, vec3 k, float a) {
  float c = cos(a);
  return v * c + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - c);
}
