varying float vFade;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  float star = exp(-r * r * 6.0) + 0.4 * exp(-abs(p.x * p.y) * 40.0) * (1.0 - r);
  float a = clamp(star, 0.0, 1.0) * vFade * uIntensity;
  vec3 col = mix(uColor, uColor2, exp(-r * r * 12.0));
  gl_FragColor = vec4(col, a);
}
