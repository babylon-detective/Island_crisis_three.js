// Field ability highlighter (FieldHighlighter.ts): an additive glow drawn on a
// copy of a level mesh. uPush > 0 inflates it along the normal (outline shell,
// drawn back-faces only); uPush = 0 is the inner rim pass on the front faces.
uniform float uPush;   // outline thickness in metres (view space)

varying vec3 vNormalV;
varying vec3 vViewDirV;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  mv.xyz += n * uPush;
  vNormalV = n;
  vViewDirV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
