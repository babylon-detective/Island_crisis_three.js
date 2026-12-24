// spell-bolt — white-hot core with a coloured glow, flickering as it dies.
uniform float uMode;
varying float vSide;
varying float vT;
varying float vBranch;

void main() {
  float d = abs(vSide);
  float core = 1.0 - smoothstep(0.12, 0.24, d);
  float glow = exp(-d * d * 7.0) * (1.0 - smoothstep(0.8, 1.0, d));
  float flick = 0.6 + 0.4 * step(0.35, vfxHash(vec2(floor(uTime * 24.0), 3.0)));
  float env = uMode < 0.5
    ? step(vT, uProgress * 12.0) * (1.0 - smoothstep(0.45, 1.0, uProgress))
    : vfxEnvelope(0.12, 0.08) * smoothstep(0.0, 0.12, vT) * (1.0 - smoothstep(0.88, 1.0, vT));
  float a = (core + glow * 0.6) * env * flick * mix(1.0, 0.65, vBranch) * uIntensity;
  gl_FragColor = vec4(mix(uColor, uColor2, core), a);
}
