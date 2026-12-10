import * as THREE from 'three'

/**
 * Wind sway for level trees.
 *
 * Trees exported by scripts/blender/environments/level_01/build_forests.py carry a
 * per-vertex `_sway` attribute (glTF `_SWAY`):
 *   x  bend weight  0 at the trunk base → 1 at the crown tips
 *   y  phase        0..1 per branch / leaf card
 *   z  flutter      1 on leaf cards
 *
 * registerLevel() gives every mesh with that attribute a sway-enabled copy of its
 * material (custom wood ShaderMaterial or glTF MeshStandardMaterial) plus a matching
 * shadow depth material. All of them share one uniform set, so update() is one write.
 * Must run before DistanceLODSystem.registerLevelMesh, which snapshots materials.
 */

const SWAY_GLSL = /* glsl */ `
attribute vec3 _sway;
uniform float uSwayTime;
uniform vec2 uSwayWind;
uniform float uSwayStrength;
uniform float uLeafFlutter;

// Object-space offset for a vertex of a swaying tree (Y-up, origin at the trunk base).
vec3 treeSwayOffset(vec3 p) {
  if (_sway.x <= 0.0 && _sway.z <= 0.0) return vec3(0.0);
  vec3 root = modelMatrix[3].xyz;
  float s = length(modelMatrix[1].xyz);
  float h = max(p.y, 0.0) * s;                       // metres above the root
  vec2 wd = length(uSwayWind) > 1e-4 ? normalize(uSwayWind) : vec2(1.0, 0.0);
  vec3 dir = vec3(wd.x, 0.0, wd.y);
  vec3 perp = vec3(-wd.y, 0.0, wd.x);
  float t = uSwayTime;
  float seed = root.x * 0.113 + root.z * 0.071;      // trees don't move in lockstep
  float gust = 0.65 + 0.35 * sin(t * 0.31 + seed);
  float osc = 0.7 * sin(t * 0.9 + seed) + 0.3 * sin(t * 1.7 + seed * 1.3);
  float w = _sway.x;
  float bend = uSwayStrength * 0.012 * h * w * w * gust;
  float ph = _sway.y * 6.2831853;
  vec3 off = dir * bend * (0.6 + 0.4 * osc)          // lean with the wind + slow rock
           + perp * bend * 0.35 * sin(t * 2.3 + ph); // branches out of phase
  off += _sway.z * uLeafFlutter * 0.15 * (0.5 + 0.5 * gust) *
         vec3(sin(t * 7.0 + ph * 13.0), 0.5 * sin(t * 9.0 + ph * 7.0), cos(t * 8.0 + ph * 11.0));
  return inverse(mat3(modelMatrix)) * off;            // world metres → object space
}
`

export interface TreeSwayUniforms {
  uSwayTime: { value: number }
  uSwayWind: { value: THREE.Vector2 }
  uSwayStrength: { value: number }
  uLeafFlutter: { value: number }
  [key: string]: THREE.IUniform
}

export class TreeSwaySystem {
  readonly uniforms: TreeSwayUniforms
  private readonly swayed = new Map<THREE.Material, THREE.Material>()
  private depthMaterial: THREE.MeshDepthMaterial | null = null
  private meshCount = 0

  /** windUniform: share the ocean's wind direction uniform so trees bend with the waves. */
  constructor(windUniform?: { value: THREE.Vector2 }) {
    this.uniforms = {
      uSwayTime: { value: 0 },
      uSwayWind: windUniform ?? { value: new THREE.Vector2(1, 0.5) },
      uSwayStrength: { value: 1.0 },
      uLeafFlutter: { value: 1.0 },
    }
  }

  /** Enable sway on every mesh that has the `_sway` attribute. Returns how many. */
  registerLevel(meshes: THREE.Mesh[]): number {
    let n = 0
    for (const mesh of meshes) {
      if (!mesh.geometry.getAttribute('_sway')) continue
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      const out = mats.map((m) => this.swayMaterial(m))
      mesh.material = Array.isArray(mesh.material) ? out : out[0]
      mesh.customDepthMaterial = this.getDepthMaterial()
      n++
    }
    this.meshCount += n
    return n
  }

  get count(): number { return this.meshCount }

  setStrength(v: number): void { this.uniforms.uSwayStrength.value = v }
  setFlutter(v: number): void { this.uniforms.uLeafFlutter.value = v }

  update(timeMs: number): void {
    this.uniforms.uSwayTime.value = timeMs * 0.001
  }

  private swayMaterial(base: THREE.Material): THREE.Material {
    const cached = this.swayed.get(base)
    if (cached) return cached
    let mat: THREE.Material
    if (base instanceof THREE.ShaderMaterial) {
      // Custom level shaders (wood): rebuild with the same shaders and shared uniform
      // references (lights, sun…), plus the sway uniforms and displaced position.
      const vs = injectIntoShaderMaterial(base.vertexShader)
      if (!vs) {
        console.warn(`🌳 TreeSway: couldn't patch vertex shader of "${base.name}", left static`)
        return base
      }
      const m = new THREE.ShaderMaterial({
        vertexShader: vs,
        fragmentShader: base.fragmentShader,
        uniforms: { ...base.uniforms, ...this.uniforms },
        defines: { ...base.defines },
        lights: base.lights,
        side: base.side,
        transparent: base.transparent,
      })
      m.name = `${base.name || 'shader'}+sway`
      mat = m
    } else {
      mat = base.clone()
      mat.name = `${base.name}+sway`
      this.patchBuiltin(mat)
    }
    this.swayed.set(base, mat)
    return mat
  }

  /** Built-in three materials: add the offset right after `transformed` is set up. */
  private patchBuiltin(mat: THREE.Material): void {
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms)
      shader.vertexShader = SWAY_GLSL + shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n  transformed += treeSwayOffset(position);',
      )
    }
    mat.customProgramCacheKey = () => 'tree-sway'
  }

  private getDepthMaterial(): THREE.MeshDepthMaterial {
    if (!this.depthMaterial) {
      this.depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
      this.patchBuiltin(this.depthMaterial)
    }
    return this.depthMaterial
  }
}

/** Custom level vertex shaders use `position` directly; route it through the offset. */
function injectIntoShaderMaterial(src: string): string | null {
  const main = /void\s+main\s*\(\s*\)\s*\{/
  if (!main.test(src) || !src.includes('position')) return null
  let body = src.replace(main, (m) => `${m}\n  vec3 swayedPosition = position + treeSwayOffset(position);`)
  // every use of the attribute after the declaration line → swayedPosition
  const start = body.indexOf('vec3 swayedPosition')
  const head = body.slice(0, start + 'vec3 swayedPosition = position + treeSwayOffset(position);'.length)
  const tail = body.slice(head.length).replace(/\bposition\b/g, 'swayedPosition')
  body = head + tail
  return SWAY_GLSL + body
}
