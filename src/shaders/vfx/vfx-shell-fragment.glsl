// impactBurst — expanding sphere shell: bright fresnel edge breaking up with
// noise as it grows and fades.
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  float rim = pow(max(0.0, 1.0 - abs(dot(vNormalV, vViewDir))), 2.2);
  float crack = vfxFbm(vUv * vec2(12.0, 6.0) + uTime * 0.8);
  float breakup = smoothstep(uProgress * 0.9 - 0.1, uProgress * 0.9 + 0.2, crack);
  float env = 1.0 - smoothstep(0.35, 1.0, uProgress);
  float flash = (1.0 - smoothstep(0.0, 0.18, uProgress)) * 0.6;
  float a = (rim * breakup + flash) * env * uIntensity;
  vec3 col = mix(uColor2, uColor, uProgress);
  gl_FragColor = vec4(col, a);
}
