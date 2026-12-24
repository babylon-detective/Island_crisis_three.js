// Shared by spell-vine-vertex and spell-thorn-vertex: the stem centre line.
// aVine0 = start angle, ring radius, height, thickness
// aVine1 = seed, curl (radians wound around the target), top radius factor, delay
uniform float uGrowTime;
attribute vec4 aVine0;
attribute vec4 aVine1;

float vineGrow() {
  float el = uProgress * uDuration;
  float g = clamp((el - aVine1.w) / uGrowTime, 0.0, 1.0);
  g = 1.0 - pow(1.0 - g, 3.0);
  return g * (1.0 - smoothstep(uDuration - 0.45, uDuration, el));
}
vec3 vineAt(float s) {
  float a = aVine0.x + aVine1.y * s * s + 0.25 * sin(s * 7.0 + aVine1.x * 20.0);
  float r = aVine0.y * mix(1.0, aVine1.z, smoothstep(0.0, 1.0, s));
  float sway = sin(uTime * 6.0 + aVine1.x * 30.0 + s * 4.0) * 0.05 * s;
  return vec3(cos(a) * r + sway, aVine0.z * s - 0.12, sin(a) * r + sway);
}
// Stem frame at s: tangent, and two directions across the stem.
void vineFrame(float s, out vec3 c, out vec3 t, out vec3 x, out vec3 z) {
  c = vineAt(s);
  t = normalize(vineAt(s + 0.02) - vineAt(s - 0.02));
  float a = aVine0.x + aVine1.y * s * s;
  z = normalize(cross(t, vec3(cos(a), 0.01, sin(a))));
  x = cross(z, t);
}
float vineThickness(float t, float grow) {
  return aVine0.w * pow(max(0.0, 1.0 - t), 0.6) * smoothstep(0.0, 0.25, grow);
}
