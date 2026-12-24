// spell-ice — faceted ice: scene lighting plus a cool inner glow and bright edges.
uniform float uAlpha;

void main() {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorldPosition);
  float rim = pow(1.0 - abs(dot(n, v)), 2.0);
  vec3 base = mix(uColor, uColor2, vTint * 0.7);
  vec3 col = applyLighting(base, n, vWorldPosition, vWorldPosition, 1.0);
  col += uColor * 0.18 + uColor2 * rim * 0.45;
  float glint = step(0.93, dot(reflect(-v, n), normalize(uSunDirection)));
  col += uColor2 * glint * 0.4;
  gl_FragColor = vec4(col, clamp(uAlpha + rim * 0.35, 0.0, 1.0));
}
