// spell-ice — instanced crystals planted on a ring around the target.
// aIce0 = angle, ring radius, height, width; aIce1 = seed, outward tilt, delay, yaw.
uniform float uRingFrom;    // ring radius multiplier at the start …
uniform float uRingTo;      // … and at the end of uRingTime
uniform float uRingTime;
uniform float uShatterAt;   // seconds; < 0 = never, melts into the ground instead
attribute vec4 aIce0;
attribute vec4 aIce1;

void main() {
  float el = uProgress * uDuration;
  float grow = smoothstep(aIce1.z, aIce1.z + 0.16, el);
  if (uShatterAt < 0.0) grow *= 1.0 - smoothstep(uDuration - 0.4, uDuration, el);
  vec3 outward = vec3(cos(aIce0.x), 0.0, sin(aIce0.x));
  vec3 tangent = vec3(-outward.z, 0.0, outward.x);
  vec3 up = vec3(0.0, 1.0, 0.0);

  vec3 scale = vec3(aIce0.w, aIce0.z * grow, aIce0.w);
  vec3 p = spellRotate(position * scale, up, aIce1.w);
  vec3 n = spellRotate(normalize(normal / max(scale, vec3(0.01))), up, aIce1.w);
  p = spellRotate(p, tangent, -aIce1.y);
  n = spellRotate(n, tangent, -aIce1.y);

  float ts = uShatterAt < 0.0 ? 0.0 : max(0.0, el - uShatterAt);
  if (ts > 0.0) {
    vec3 mid = spellRotate(vec3(0.0, aIce0.z * 0.5, 0.0), tangent, -aIce1.y);
    float spin = ts * (5.0 + aIce1.x * 9.0);
    float shrink = 1.0 - smoothstep(0.25, 0.7, ts);
    p = spellRotate(p - mid, tangent, spin) * shrink * 0.75 + mid;
    n = spellRotate(n, tangent, spin);
    p += outward * ts * (3.0 + aIce1.x * 3.0) + up * (ts * (2.0 + 3.0 * aIce1.x) - 6.0 * ts * ts);
  }
  float close = smoothstep(0.0, 1.0, el / max(0.01, uRingTime));
  p += outward * aIce0.y * mix(uRingFrom, uRingTo, close);
  p.y -= 0.05 + 0.3 * (1.0 - grow);
  vTint = position.y;
  vLocal = position;
  spellLitOutput(p, n);
}
