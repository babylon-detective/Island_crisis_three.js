// spell-wind (uses vfx-vertex):
//   uMode 0 funnel — open cone; integer angular frequencies keep the seam invisible
//   uMode 1 blade  — flat crescent slicing forward (+uv.y)
uniform float uMode;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

void main() {
  float a;
  float hot;
  if (uMode < 0.5) {
    float u = vUv.x * 6.28318;
    float wob = vfxNoise(vec2(vUv.y * 5.0, uTime * 1.5)) * 2.0;
    float s1 = sin(u * 2.0 + vUv.y * 11.0 - uTime * 13.0 + wob);
    float s2 = sin(u * 3.0 + vUv.y * 19.0 - uTime * 17.0 - wob);
    float s3 = sin(u * 5.0 + vUv.y * 7.0 - uTime * 21.0);
    float streak = smoothstep(0.45, 0.95, s1) * 0.7 + smoothstep(0.7, 1.0, s2) * 0.6 + smoothstep(0.85, 1.0, s3) * 0.35;
    float rim = pow(max(0.0, 1.0 - abs(dot(vNormalV, vViewDir))), 2.0);
    float ends = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.7, 1.0, vUv.y));
    a = (streak * 0.6 + rim * 0.3) * ends * vfxEnvelope(0.2, 0.12);
    hot = smoothstep(0.8, 1.3, streak);
  } else {
    vec2 p = vec2(vUv.x * 2.0 - 1.0, vUv.y * 2.0 - 0.9);
    float outer = 1.0 - length(p);
    float inner = length(p - vec2(0.0, -0.42)) - 0.92;
    float blade = smoothstep(0.0, 0.05, outer) * smoothstep(0.0, 0.3, inner);
    float lines = 0.6 + 0.4 * vfxNoise(vec2(p.x * 3.0, p.y * 22.0));
    a = blade * lines * vfxEnvelope(0.1, 0.3);
    hot = 1.0 - smoothstep(0.0, 0.12, outer);
  }
  gl_FragColor = vec4(mix(uColor, uColor2, hot), a * uIntensity);
}
