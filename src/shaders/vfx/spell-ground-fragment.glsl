// spell-ground — flat decal under a target (uses vfx-vertex, normal blending).
//   uMode 0 cracks — dark voronoi fissures spreading outwards
//   uMode 1 frost  — pale icy sheet with crystalline veins
uniform float uMode;
uniform float uDuration;
uniform float uCells;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

// Distance to the nearest voronoi cell edge.
float cellEdge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = vec2(vfxHash(i + g), vfxHash(i + g + 19.7));
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return d2 - d1;
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p) + (vfxNoise(p * 5.0) - 0.5) * 0.25;
  float elapsed = uProgress * uDuration;
  float front = smoothstep(0.0, 0.45, elapsed) * 0.95;
  float fade = 1.0 - smoothstep(uDuration - 0.5, uDuration, elapsed);
  float mask = (1.0 - smoothstep(front - 0.12, front, r)) * fade;
  float edge = cellEdge(p * uCells);
  vec3 col;
  float a;
  if (uMode < 0.5) {
    float w = mix(0.13, 0.03, clamp(r, 0.0, 1.0));
    float crack = 1.0 - smoothstep(w * 0.5, w, edge);
    a = (crack * 0.9 + (1.0 - clamp(r, 0.0, 1.0)) * 0.3) * mask;
    col = uColor * 0.12;
  } else {
    float vein = 1.0 - smoothstep(0.02, 0.09, edge);
    a = (0.35 + 0.3 * vfxFbm(p * 9.0) + vein * 0.35) * mask;
    col = mix(uColor, uColor2, vein) * 0.75;
  }
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}
