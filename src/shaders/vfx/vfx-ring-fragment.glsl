// Ground decal (plane rotated flat): two modes.
//   uMode 0 — areaRing: shockwave band expanding outwards + rune noise inside.
//   uMode 1 — targetMarker: steady rotating dashed ring that pulses.
uniform float uMode;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float a;
  vec3 col;
  if (uMode < 0.5) {
    float front = uProgress;
    float d = (r - front) * 9.0;
    float band = exp(-d * d);
    float runes = smoothstep(0.62, 0.8, vfxNoise(vec2(ang * 6.0, r * 10.0 - uTime * 2.0))) * step(r, front);
    float env = 1.0 - smoothstep(0.6, 1.0, uProgress);
    a = (band + runes * 0.45) * env * (1.0 - smoothstep(0.95, 1.0, r));
    col = mix(uColor, uColor2, band);
  } else {
    float ring = smoothstep(0.08, 0.0, abs(r - 0.8));
    float dash = step(0.5, fract((ang / 6.28318) * 12.0 + uTime * 0.25));
    float inner = smoothstep(0.05, 0.0, abs(r - 0.55)) * 0.5;
    float pulse = 0.7 + 0.3 * sin(uTime * 5.0);
    a = (ring * dash + inner) * pulse;
    col = mix(uColor, uColor2, inner);
  }
  a *= uIntensity;
  gl_FragColor = vec4(col, a);
}
