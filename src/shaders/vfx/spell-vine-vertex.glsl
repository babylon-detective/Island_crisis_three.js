// spell-vine — tube around the stem line. position = (cos, t, sin).
void main() {
  float grow = vineGrow();
  float t = position.y;
  vec3 c, tangent, x, z;
  vineFrame(t * grow, c, tangent, x, z);
  vec3 dir = x * position.x + z * position.z;
  float knots = 1.0 + 0.18 * sin(t * 34.0 + aVine1.x * 9.0);
  vTint = t;
  vLocal = vec3(atan(position.z, position.x), t * aVine0.z, aVine1.x);
  spellLitOutput(c + dir * vineThickness(t, grow) * knots, dir);
}
