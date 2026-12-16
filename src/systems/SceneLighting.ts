import * as THREE from 'three'

// ============================================================================
// SCENE LIGHTING UNIFORMS — shared by reference with every custom shader that
// uses src/shaders/common/lighting-fragment.glsl (land, sand, concrete, wood,
// climb platforms) and the character shader. Written by main.ts
// (updateSunPosition: hemisphere ambient) and LocalLightSystem (lanterns).
// See docs/LIGHTING.md.
// ============================================================================

export const LOCAL_LIGHT_SLOTS = 4

export const SCENE_LIGHT_UNIFORMS = {
  uSkyAmbient: { value: new THREE.Color(0.34, 0.38, 0.44) },
  uGroundAmbient: { value: new THREE.Color(0.16, 0.14, 0.12) },
  uLocalLightPos: { value: Array.from({ length: LOCAL_LIGHT_SLOTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uLocalLightColor: { value: Array.from({ length: LOCAL_LIGHT_SLOTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
  /** 0 = sun shadows apply, 1 = ignored (night: the sun shadow map is frozen). */
  uSunShadowOff: { value: 0 },
  /** Aerial perspective: neutral haze grey the far distance flattens toward. */
  uAerialColor: { value: new THREE.Color(0.32, 0.33, 0.35) },
  /** x = near (m), y = far (m), z = saturation kept at distance, w = strength. */
  uAerialParams: { value: new THREE.Vector4(25, 220, 0.15, 0.85) },
  /** How much the far end melts into uAerialColor. */
  uAerialHaze: { value: 0.35 },
}

/** Spread into a ShaderMaterial's uniforms: the same uniform objects, shared. */
export function sceneLightUniforms(): typeof SCENE_LIGHT_UNIFORMS {
  return { ...SCENE_LIGHT_UNIFORMS }
}

/**
 * Sun as the primary light of NPC character materials (shared references; the
 * player gets per-frame dominant lights from main.ts updateCharacterLighting).
 * Intensity is the shader-scale sun intensity (not the π-scaled three.js one).
 */
export const CHAR_SUN_UNIFORMS = {
  uLightDir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() },
  uLightColor: { value: new THREE.Color(1.0, 1.0, 0.95) },
  uLightIntensity: { value: 1.0 },
}

/**
 * Aerial perspective for built-in materials (glTF MeshStandardMaterial etc.).
 * Replaces three's fog_fragment chunk: instead of fading to a flat fog colour
 * (which made distant buildings lighter and bluer), distance desaturates and
 * compresses values toward the neutral `scene.fog.color`, with only the far end
 * melting into it — the same curve as applyAerial() in lighting-fragment.glsl.
 * fogNear / fogFar come from scene.fog (main.ts keeps them equal to
 * uAerialParams.x / y). Saturation / strength / haze are baked in as constants
 * from SCENE_LIGHT_UNIFORMS at install time (built-in shaders compile once).
 */
export function installAerialFogChunk(): void {
  const p = SCENE_LIGHT_UNIFORMS.uAerialParams.value
  const f = (n: number) => n.toFixed(3)
  THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  {
    const vec3 IC_LUM = vec3( 0.2126, 0.7152, 0.0722 );
    float lum = dot( gl_FragColor.rgb, IC_LUM );
    vec3 grey = mix( vec3( lum ), gl_FragColor.rgb, ${f(p.z)} );
    float flatLum = mix( lum, dot( fogColor, IC_LUM ), 0.5 );
    vec3 flattened = grey * ( flatLum / max( lum, 1e-4 ) );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, flattened, fogFactor * ${f(p.w)} );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor * fogFactor * ${f(SCENE_LIGHT_UNIFORMS.uAerialHaze.value)} );
  }
#endif
`
}
