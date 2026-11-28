// Shared VFX helpers (prepended to every VFX fragment shader by VFXSystem).
uniform float uTime;
uniform float uProgress;   // 0 → 1 over the effect's life
uniform float uIntensity;
uniform vec3 uColor;       // element primary
uniform vec3 uColor2;      // element secondary (hot core / highlight)

float vfxHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vfxNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(vfxHash(i), vfxHash(i + vec2(1.0, 0.0)), u.x),
             mix(vfxHash(i + vec2(0.0, 1.0)), vfxHash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float vfxFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vfxNoise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}

// Fade in over the first `a` of life, out over the last `b`.
float vfxEnvelope(float a, float b) {
  return smoothstep(0.0, a, uProgress) * (1.0 - smoothstep(1.0 - b, 1.0, uProgress));
}
