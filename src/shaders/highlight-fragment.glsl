// Field ability highlighter glow (see highlight-vertex.glsl). Additive and
// unlit on purpose: it is UI, readable by day and night, in the ability's
// element colour. uIntensity rises on the locked target; uTime drives the pulse.
uniform vec3  uColor;
uniform float uIntensity;
uniform float uTime;
uniform float uRim;      // 1 = rim pass (fresnel), 0 = outline shell (solid)

varying vec3 vNormalV;
varying vec3 vViewDirV;

void main() {
  float pulse = 0.75 + 0.25 * sin(uTime * 4.0);
  float facing = abs(dot(normalize(vNormalV), normalize(vViewDirV)));
  float fresnel = pow(1.0 - facing, 2.0);
  float a = mix(0.85, fresnel, uRim) * uIntensity * pulse;
  gl_FragColor = vec4(uColor * a, a);
}
