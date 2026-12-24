// spell-thorn — spikes seated on the same stem line. aThorn = position along the
// stem, angle around it, length. Each pops out as the growing stem passes it.
attribute vec3 aThorn;

void main() {
  float grow = vineGrow();
  vec3 c, tangent, x, z;
  vineFrame(aThorn.x * grow, c, tangent, x, z);
  vec3 dir = normalize(x * cos(aThorn.y) + z * sin(aThorn.y) + tangent * 0.35);
  vec3 side = normalize(cross(dir, tangent));
  vec3 fwd = cross(side, dir);
  float pop = smoothstep(aThorn.x, aThorn.x + 0.2, grow * 1.2);
  float len = aThorn.z * pop;
  vec3 p = c + dir * vineThickness(aThorn.x, grow) * 0.7
    + dir * position.y * len + (side * position.x + fwd * position.z) * len * 0.28;
  vTint = 1.0;
  vLocal = vec3(0.0, position.y, 2.0);
  spellLitOutput(p, normalize(side * normal.x + dir * normal.y + fwd * normal.z));
}
