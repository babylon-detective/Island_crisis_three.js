// spell-vine / spell-thorn — bark (uColor) turning to fresh growth (uColor2) at the tip.
// Thorns mark themselves with vLocal.z = 2.
void main() {
  vec3 base;
  if (vLocal.z > 1.5) {
    base = mix(uColor2 * 0.6, vec3(0.85, 0.75, 0.55), vLocal.y);
  } else {
    float bark = vfxNoise(vec2(vLocal.x * 3.0, vLocal.y * 9.0 + vLocal.z * 40.0));
    base = mix(uColor, uColor2, smoothstep(0.25, 0.95, vTint)) * (0.65 + 0.6 * bark);
  }
  vec3 col = applyLighting(base, vNormalW, vWorldPosition, vWorldPosition, 1.0);
  // Brightness floor: the retro pass crushes dim browns to black at night.
  col = max(col, base * (0.45 + 0.4 * normalize(vNormalW).y));
  gl_FragColor = vec4(col, 1.0);
}
