// spell-slab — broken ground pieces. Every vertex carries its piece's centre and
// seed, so each piece jolts and tilts on its own.
// aSeed.xy = random, aSeed.z = distance from the epicentre (0..1).
uniform float uAmp;
attribute vec3 aCenter;
attribute vec3 aSeed;

void main() {
  float el = uProgress * uDuration;
  float start = aSeed.z * 0.22;
  float on = smoothstep(start, start + 0.1, el) * (1.0 - smoothstep(uDuration - 0.5, uDuration - 0.05, el));
  float phase = aSeed.x * 6.28318;
  // Two unrelated rhythms per piece read as chaotic rather than as a wave.
  float jolt = pow(abs(sin(el * (8.0 + aSeed.y * 9.0) + phase)), 1.5) * 0.65
             + pow(abs(sin(el * (17.0 + aSeed.x * 8.0) + phase * 2.3)), 3.0) * 0.35;
  float calm = 1.0 - 0.75 * smoothstep(uDuration * 0.45, uDuration - 0.4, el);
  float power = uAmp * calm * (0.45 + 0.9 * aSeed.y);
  float y = mix(-0.42, 0.04 + jolt * power, on);
  float tilt = (aSeed.x - 0.5) * 0.35 * on + sin(el * (9.0 + aSeed.y * 7.0) + phase) * power * 0.7 * on;
  vec3 axis = vec3(cos(phase), 0.0, sin(phase));
  vec3 p = spellRotate(position - aCenter, axis, tilt) + aCenter;
  p.y += y;
  vTint = step(0.5, normal.y);
  vLocal = position;
  spellLitOutput(p, spellRotate(normal, axis, tilt));
}
