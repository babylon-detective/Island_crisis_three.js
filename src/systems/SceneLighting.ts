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
