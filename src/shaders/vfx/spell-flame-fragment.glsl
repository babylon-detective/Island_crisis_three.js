// spell-flame — noisy puff with a stepped (cel) heat ramp: hot core → element
// colour → dark ember as vLife rises.
varying vec2 vUv;
varying float vLife;
varying float vSeed;
varying float vFade;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float n = vfxFbm(vUv * 3.0 + vec2(vSeed * 17.0, vSeed * 9.0 - uTime * 1.8));
  float body = 1.0 - length(p) - (0.75 - n) * 0.7 - vLife * 0.3;
  float a = smoothstep(0.0, 0.18, body) * vFade * (1.0 - vLife * vLife);
  if (a < 0.01) discard;
  float heat = clamp(body * 1.6 + (1.0 - vLife) * 0.35, 0.0, 1.0);
  vec3 col = mix(uColor * vec3(0.55, 0.25, 0.2), uColor, smoothstep(0.22, 0.3, heat));
  col = mix(col, uColor2, smoothstep(0.62, 0.72, heat));
  gl_FragColor = vec4(col, a * 0.55 * uIntensity);
}
