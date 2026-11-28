// healSparkle — point particles spiralling upward around the target.
// aSeed.x = angle offset, aSeed.y = height phase, aSeed.z = radius jitter.
uniform float uTime;
uniform float uProgress;
uniform float uSize;
attribute vec3 aSeed;
varying float vFade;

void main() {
  float t = fract(aSeed.y + uProgress * 1.4);
  float ang = aSeed.x + t * 6.0;
  float radius = (0.35 + aSeed.z * 0.45) * (1.0 - t * 0.5);
  vec3 p = vec3(cos(ang) * radius, t * 2.2, sin(ang) * radius);
  vFade = sin(t * 3.14159) * (1.0 - smoothstep(0.75, 1.0, uProgress)) * smoothstep(0.0, 0.1, uProgress);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * (1.0 + aSeed.z) / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}
