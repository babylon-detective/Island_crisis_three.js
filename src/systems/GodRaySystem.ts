import * as THREE from 'three'

// ============================================================================
// GOD RAYS — sun shafts by raymarching the sun's shadow map (low resolution)
// ============================================================================
//
// For every pixel of a ¼-resolution buffer: reconstruct the view ray from the
// scene depth, march N jittered steps from the camera, and count how many
// samples the sun's shadow map sees as lit. Lit samples scatter sunlight
// toward the camera (Henyey-Greenstein phase). Shadowed interiors and forest
// floors stay dark except along the beams that pass through window lattices,
// arches and canopy gaps. Works with the sun off-screen, unlike screen-space
// radial blur. The result is added in RetroPostProcessingSystem before tone
// mapping. See docs/LIGHTING.md.

export interface GodRaySettings {
  enabled: boolean
  /** Scattering density per metre. */
  density: number
  /** Max march distance from the camera (m). */
  maxDistance: number
  /** March steps (≤ 32). */
  steps: number
  /** Henyey-Greenstein g: 0 = uniform, 0.8 = strongly toward the sun. */
  anisotropy: number
  /** Final multiplier in the composite. */
  strength: number
  /** Haze thins with height: exp(-heightFalloff · y). */
  heightFalloff: number
  /** Buffer resolution divisor relative to the scene render target. */
  divisor: number
  /**
   * Extra scattering when most of the ray is shadowed (interiors, forest
   * floor): density × (1 + boost · occluded²). Keeps open daylight a faint
   * haze while beams through windows and canopy gaps read clearly.
   */
  enclosureBoost: number
}

export const GOD_RAY_DEFAULTS: GodRaySettings = {
  enabled: true,
  density: 0.0025,
  maxDistance: 60,
  steps: 16,
  anisotropy: 0.55,
  strength: 1.0,
  heightFalloff: 0.02,
  divisor: 4,
  enclosureBoost: 20,
}

export interface SunSource {
  light: THREE.DirectionalLight
  /** Unit vector toward the sun. */
  direction: THREE.Vector3
  /** Shader-scale sun intensity (0 at night). */
  intensity: () => number
}

const VERT = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

const FRAG = /* glsl */`
uniform sampler2D tDepth;
uniform sampler2D tShadow;
uniform mat4 uShadowMatrix;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uDensity;
uniform float uMaxDist;
uniform float uSteps;
uniform float uG;
uniform float uHeightFalloff;
uniform float uEnclosure;
varying vec2 vUv;

const float UnpackDownscale = 255. / 256.;
const vec4 PackFactors = vec4(1.0, 256.0, 256.0 * 256.0, 256.0 * 256.0 * 256.0);
const vec4 UnpackFactors4 = vec4(UnpackDownscale / PackFactors.rgb, 1.0 / PackFactors.a);

float bayer4(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  int i = int(q.x + q.y * 4.0);
  // 4x4 Bayer, normalised
  float m[16];
  m[0]=0.0; m[1]=8.0; m[2]=2.0; m[3]=10.0; m[4]=12.0; m[5]=4.0; m[6]=14.0; m[7]=6.0;
  m[8]=3.0; m[9]=11.0; m[10]=1.0; m[11]=9.0; m[12]=15.0; m[13]=7.0; m[14]=13.0; m[15]=5.0;
  for (int k = 0; k < 16; k++) if (k == i) return (m[k] + 0.5) / 16.0;
  return 0.5;
}

float sunVisibility(vec3 p) {
  vec4 sc = uShadowMatrix * vec4(p, 1.0);
  vec3 c = sc.xyz / sc.w;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0 || c.z > 1.0) return 1.0;
  float d = dot(texture2D(tShadow, c.xy), UnpackFactors4);
  return step(c.z - 0.002, d);
}

void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 view = uInvProj * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  view /= view.w;
  vec3 world = (uCamWorld * vec4(view.xyz, 1.0)).xyz;
  vec3 ray = world - uCamPos;
  float len = length(ray);
  vec3 rd = ray / max(len, 1e-4);
  float L = min(len, uMaxDist);

  float jitter = bayer4(gl_FragCoord.xy);
  float stepLen = L / uSteps;
  float acc = 0.0;
  float lit = 0.0;
  for (int i = 0; i < 32; i++) {
    if (float(i) >= uSteps) break;
    float t = (float(i) + jitter) * stepLen;
    vec3 p = uCamPos + rd * t;
    float v = sunVisibility(p);
    lit += v;
    acc += v * exp(-uHeightFalloff * max(p.y, 0.0));
  }
  float occluded = 1.0 - lit / uSteps;
  float scatter = acc * stepLen * uDensity * (1.0 + uEnclosure * occluded * occluded);

  // Henyey-Greenstein, normalised so isotropic = 1
  float g = uG;
  float cosT = dot(rd, uSunDir);
  float phase = (1.0 - g * g) / pow(max(1.0 + g * g - 2.0 * g * cosT, 1e-4), 1.5);

  gl_FragColor = vec4(uSunColor * scatter * phase, 1.0);
}
`

export class GodRaySystem {
  readonly settings: GodRaySettings = { ...GOD_RAY_DEFAULTS }
  private readonly target: THREE.WebGLRenderTarget
  private readonly material: THREE.ShaderMaterial
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly _color = new THREE.Color()
  private active = false

  constructor(private readonly sun: SunSource) {
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    })
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDepth: { value: null },
        tShadow: { value: null },
        uShadowMatrix: { value: new THREE.Matrix4() },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
        uDensity: { value: 0 },
        uMaxDist: { value: 60 },
        uSteps: { value: 16 },
        uG: { value: 0.55 },
        uHeightFalloff: { value: 0.02 },
        uEnclosure: { value: 20 },
      },
    })
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material)
    quad.frustumCulled = false
    this.scene.add(quad)
  }

  /** The rays texture to composite, or null when inactive this frame. */
  get texture(): THREE.Texture | null {
    return this.active ? this.target.texture : null
  }

  /**
   * Render the rays for this frame. depth = the scene depth texture (same
   * size as the scene target). Returns false (and composites nothing) when
   * disabled, at night or before the first shadow map exists.
   */
  render(renderer: THREE.WebGLRenderer, depth: THREE.DepthTexture, sceneW: number, sceneH: number, camera: THREE.Camera): boolean {
    const s = this.settings
    const intensity = this.sun.intensity()
    const shadowMap = this.sun.light.shadow?.map?.texture
    this.active = s.enabled && intensity > 0.001 && !!shadowMap && (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true
    if (!this.active) return false

    const w = Math.max(1, Math.floor(sceneW / s.divisor))
    const h = Math.max(1, Math.floor(sceneH / s.divisor))
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h)

    const u = this.material.uniforms
    u.tDepth.value = depth
    u.tShadow.value = shadowMap
    u.uShadowMatrix.value.copy(this.sun.light.shadow.matrix)
    u.uInvProj.value.copy((camera as THREE.PerspectiveCamera).projectionMatrixInverse)
    u.uCamWorld.value.copy(camera.matrixWorld)
    u.uCamPos.value.setFromMatrixPosition(camera.matrixWorld)
    u.uSunDir.value.copy(this.sun.direction).normalize()
    u.uSunColor.value.copy(this._color.copy(this.sun.light.color).multiplyScalar(intensity * s.strength))
    u.uDensity.value = s.density
    u.uMaxDist.value = s.maxDistance
    u.uSteps.value = Math.max(4, Math.min(32, Math.round(s.steps)))
    u.uG.value = s.anisotropy
    u.uHeightFalloff.value = s.heightFalloff
    u.uEnclosure.value = s.enclosureBoost

    const prev = renderer.getRenderTarget()
    renderer.setRenderTarget(this.target)
    renderer.render(this.scene, this.camera)
    renderer.setRenderTarget(prev)
    return true
  }

  dispose(): void {
    this.target.dispose()
    this.material.dispose()
  }
}
