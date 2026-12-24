// spell-flame — instanced camera-facing flame puffs (one quad per aSeed).
//   uMode 0 stream  — flamethrower from uFrom to uTo
//   uMode 1 orbit   — tongues circling uTo while the ring closes (charge)
//   uMode 2 gather  — sucked in from a sphere to uTo (implosion)
//   uMode 3 burst   — thrown outwards from uTo
uniform float uTime;
uniform float uProgress;
uniform float uDuration;
uniform float uMode;
uniform vec3 uFrom;
uniform vec3 uTo;
uniform float uRadius;
uniform float uSize;
attribute vec4 aSeed;
varying vec2 vUv;
varying float vLife;   // 0 = young / hot, 1 = burnt out
varying float vSeed;
varying float vFade;

void main() {
  vUv = uv;
  vSeed = aSeed.x;
  float elapsed = uProgress * uDuration;
  float ang = aSeed.y * 6.28318;
  float ch = aSeed.z * 2.0 - 1.0;
  vec3 dir = vec3(cos(ang) * sqrt(1.0 - ch * ch), ch, sin(ang) * sqrt(1.0 - ch * ch));
  vec3 p;
  float size = uSize * (0.7 + 0.6 * aSeed.w);
  vFade = 1.0;

  if (uMode < 0.5) {
    float life = 0.42;
    float t = fract(aSeed.x + elapsed / life);
    float birth = elapsed - t * life;
    vFade = step(0.0, birth) * step(birth, max(0.05, uDuration - life));
    p = mix(uFrom, uTo, t * 1.08);
    p += dir * uRadius * t * (0.4 + 0.6 * aSeed.w);
    p.y += t * t * 0.25;
    size *= mix(0.25, 1.35, t);
    vLife = t;
  } else if (uMode < 1.5) {
    float closeIn = uProgress * uProgress;
    float r = uRadius * mix(1.0, 0.45, closeIn) * (0.88 + 0.24 * aSeed.w);
    float a = ang + elapsed * mix(4.0, 11.0, uProgress);
    float rise = fract(aSeed.z + elapsed * 0.9);
    p = uTo + vec3(cos(a) * r, (rise - 0.55) * 2.0, sin(a) * r);
    size *= 1.15 - 0.6 * rise;
    vLife = rise * 0.8;
    vFade = smoothstep(0.0, 0.15, uProgress) * (1.0 - smoothstep(0.92, 1.0, uProgress));
  } else if (uMode < 2.5) {
    float t = clamp(uProgress * 1.35 - aSeed.x * 0.35, 0.0, 1.0);
    p = uTo + dir * uRadius * (1.0 - t * t);
    size *= mix(1.0, 0.35, t);
    vLife = 0.5 * (1.0 - t);
    vFade = smoothstep(0.0, 0.2, t);
  } else {
    float t = 1.0 - pow(1.0 - uProgress, 3.0);
    p = uTo + dir * uRadius * t * (0.5 + 0.5 * aSeed.w);
    p.y += uProgress * uProgress * 0.5;
    size *= 1.0 + t * 0.5;
    vLife = uProgress;
  }

  vec4 mv = viewMatrix * vec4(p, 1.0);
  float spin = aSeed.x * 6.28318 + uTime * (aSeed.w - 0.5) * 2.0;
  vec2 corner = position.xy;
  mv.xy += mat2(cos(spin), sin(spin), -sin(spin), cos(spin)) * corner * size * step(0.001, vFade);
  gl_Position = projectionMatrix * mv;
}
