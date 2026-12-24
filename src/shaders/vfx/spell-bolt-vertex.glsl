// spell-bolt — instanced lightning ribbons. position.x = side (-1/1), position.y = t.
//   uMode 0 strike — aSeed.w 0: main bolt uFrom → uTo, 1: a branch forking off it
//   uMode 1 orbit  — short arcs circling uTo while the ring closes
uniform float uTime;
uniform float uProgress;
uniform float uDuration;
uniform float uMode;
uniform vec3 uFrom;
uniform vec3 uTo;
uniform float uRadius;
uniform float uWidth;
attribute vec4 aSeed;
varying float vSide;
varying float vT;
varying float vBranch;

float bHash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float bNoise(float x) {
  float i = floor(x);
  return mix(bHash(i), bHash(i + 1.0), fract(x)) * 2.0 - 1.0; // linear = jagged
}
// Re-seeded ~16x per second so the bolt snaps between shapes.
vec3 jag(float t, float seed) {
  float s = seed * 91.0 + floor(uTime * 16.0) * 7.3;
  return vec3(bNoise(t * 7.0 + s) + 0.45 * bNoise(t * 23.0 + s * 1.7),
              0.35 * bNoise(t * 11.0 + s * 2.1),
              bNoise(t * 7.0 + s * 3.3) + 0.45 * bNoise(t * 23.0 + s * 4.1));
}
vec3 mainPath(float t) {
  return mix(uFrom, uTo, t) + jag(t, 0.13) * uRadius * smoothstep(0.0, 0.1, t) * (1.0 - smoothstep(0.88, 1.0, t));
}
vec3 path(float t) {
  if (uMode > 0.5) {
    float r = uRadius * mix(1.0, 0.35, uProgress * uProgress);
    float a = aSeed.x * 6.28318 + uTime * 7.0 + t * 1.7;
    float y = (aSeed.y - 0.5) * 1.9 + (t - 0.5) * (aSeed.z - 0.5) * 1.6;
    return uTo + vec3(cos(a) * r, y, sin(a) * r) + jag(t, aSeed.x) * 0.16;
  }
  if (aSeed.w < 0.5) return mainPath(t);
  float start = 0.15 + aSeed.x * 0.65;
  float a = aSeed.y * 6.28318;
  vec3 dir = vec3(cos(a), -0.7 - aSeed.z, sin(a));
  return mainPath(start) + dir * t * (0.8 + aSeed.z * 1.6) + jag(t, aSeed.x + 0.5) * uRadius * 0.6 * smoothstep(0.0, 0.2, t);
}

void main() {
  vSide = position.x;
  vT = position.y;
  vBranch = uMode < 0.5 ? aSeed.w : 0.6;
  vec4 a = viewMatrix * vec4(path(vT), 1.0);
  vec4 b = viewMatrix * vec4(path(vT + 0.02), 1.0);
  vec2 d = b.xy - a.xy;
  d = length(d) > 1e-5 ? normalize(d) : vec2(0.0, 1.0);
  float w = uWidth * mix(1.0, 0.4 * (1.0 - vT * 0.8), step(0.5, vBranch));
  a.xy += vec2(-d.y, d.x) * vSide * w;
  gl_Position = projectionMatrix * a;
}
