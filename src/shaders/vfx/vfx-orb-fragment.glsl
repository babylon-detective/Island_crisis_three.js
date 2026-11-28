// projectile orb — camera-facing quad: hot core, swirling element halo.
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float swirl = vfxNoise(vec2(ang * 2.0 + uTime * 6.0, r * 4.0 - uTime * 3.0));
  float core = exp(-r * r * 18.0);
  float halo = exp(-r * r * 4.0) * (0.55 + 0.45 * swirl);
  float a = clamp(core + halo, 0.0, 1.0) * (1.0 - smoothstep(0.85, 1.0, r)) * uIntensity;
  vec3 col = mix(uColor, uColor2, core);
  gl_FragColor = vec4(col, a);
}
