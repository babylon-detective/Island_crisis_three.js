// chargeAura — open cylinder around the caster: rising streaks that tighten
// as the charge builds. uv.x wraps the cylinder, uv.y runs bottom → top.
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  float env = vfxEnvelope(0.25, 0.3);
  float rise = uTime * 1.6;
  float streaks = vfxFbm(vec2(vUv.x * 14.0, vUv.y * 3.0 - rise));
  streaks = smoothstep(0.45, 0.85, streaks);
  float vertical = smoothstep(0.0, 0.15, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
  float rim = pow(max(0.0, 1.0 - abs(dot(vNormalV, vViewDir))), 1.5);
  float charge = mix(0.35, 1.0, uProgress);
  float a = (streaks * 0.9 + rim * 0.35) * vertical * env * charge * uIntensity;
  vec3 col = mix(uColor, uColor2, streaks * uProgress);
  gl_FragColor = vec4(col, a);
}
