// spell-slab — uColor = broken sides, uColor2 = top surface.
void main() {
  float n = vfxFbm(vLocal.xz * 3.5 + vLocal.y * 5.0);
  float strata = 0.8 + 0.2 * step(0.5, fract(vLocal.y * 9.0 + n));
  vec3 base = mix(uColor * strata, uColor2, vTint) * (0.7 + 0.6 * n);
  vec3 col = applyLighting(base, vNormalW, vWorldPosition, vWorldPosition, 1.0);
  // Brightness floor: the retro pass crushes dim browns to black at night.
  col = max(col, base * (0.45 + 0.4 * normalize(vNormalW).y));
  gl_FragColor = vec4(col, 1.0);
}
