// Shared VFX vertex shader — passes UV, view-space normal and view direction
// for fresnel rims. Used by aura, shell, ring, beam and orb archetypes.
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
