// beam — open cylinder stretched from caster to target (uv.y along the beam):
// bright core, energy pulses travelling toward the target.
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  float facing = abs(dot(vNormalV, vViewDir));
  float core = pow(facing, 3.0);
  float pulses = smoothstep(0.55, 1.0, vfxNoise(vec2(vUv.x * 3.0, vUv.y * 10.0 - uTime * 9.0)));
  float grow = smoothstep(0.0, 0.25, uProgress);
  float reach = step(vUv.y, grow);
  float env = 1.0 - smoothstep(0.75, 1.0, uProgress);
  float a = (core * 0.9 + pulses * 0.6) * reach * env * uIntensity;
  vec3 col = mix(uColor, uColor2, core);
  gl_FragColor = vec4(col, a);
}
