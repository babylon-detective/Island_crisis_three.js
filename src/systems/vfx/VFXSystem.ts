/**
 * VFXSystem — GLSL ability effects shared by the battle and field loops.
 *
 * Raw ShaderMaterial (WebGLRenderer pipeline, like every other shader in the
 * project — TSL would require WebGPURenderer). Every archetype is additive,
 * depth-write-off, and driven by the same uniforms:
 *   uTime, uProgress (0→1 over life), uIntensity, uColor, uColor2
 *
 * Archetypes:
 *   chargeAura   — rising streak cylinder around the caster ("concentrating")
 *   projectile   — camera-facing orb + trail that arcs from → to
 *   impactBurst  — expanding fresnel shell + flash
 *   areaRing     — ground shockwave decal
 *   healSparkle  — spiralling point particles
 *   beam         — energy cylinder caster → target
 *   targetMarker — persistent pulsing ground ring (battle target)
 *
 * The layered elemental spells (`spells`) build on run() + material(), which also
 * support solid, scene-lit materials.
 *
 * Shaders: src/shaders/vfx/*.glsl (vfx-common.glsl is prepended to fragments).
 */
import * as THREE from 'three'
import vfxVertex from '../../shaders/vfx/vfx-vertex.glsl'
import vfxCommon from '../../shaders/vfx/vfx-common.glsl'
import auraFrag from '../../shaders/vfx/vfx-aura-fragment.glsl'
import orbFrag from '../../shaders/vfx/vfx-orb-fragment.glsl'
import shellFrag from '../../shaders/vfx/vfx-shell-fragment.glsl'
import ringFrag from '../../shaders/vfx/vfx-ring-fragment.glsl'
import beamFrag from '../../shaders/vfx/vfx-beam-fragment.glsl'
import sparkleVertex from '../../shaders/vfx/vfx-sparkle-vertex.glsl'
import sparkleFrag from '../../shaders/vfx/vfx-sparkle-fragment.glsl'
import litVertexCommon from '../../shaders/vfx/spell-lit-vertex-common.glsl'
import litFragmentCommon from '../../shaders/vfx/spell-lit-fragment-common.glsl'
import { LIGHTING_VERTEX_CHUNK, LIGHTING_FRAGMENT_CHUNK } from '../../shaderImports'
import { sceneLightUniforms } from '../SceneLighting'
import { SpellEffects } from './spells/SpellEffects'

export type VFXArchetype =
  | 'chargeAura' | 'projectile' | 'impactBurst' | 'areaRing' | 'healSparkle' | 'beam' | 'targetMarker'

export interface VFXColors {
  color: THREE.ColorRepresentation
  color2?: THREE.ColorRepresentation
}

/** Handle for a running effect; persistent effects (markers) must be stopped. */
export interface VFXHandle {
  stop(): void
  readonly done: boolean
}

export interface VFXMaterialOptions {
  vertex: string
  fragment: string
  colors: VFXColors
  uniforms?: Record<string, THREE.IUniform>
  /** Glowing (default) or alpha-blended. Ignored when `lit`. */
  blending?: 'additive' | 'normal'
  /** Solid, using the scene's sun / lantern / shadow lighting. */
  lit?: boolean
  /** Lit only: alpha-blend instead of opaque. */
  translucent?: boolean
}

export interface VFXRunOptions {
  object: THREE.Object3D
  materials: THREE.ShaderMaterial[]
  duration: number
  tick?: (progress: number, dt: number) => void
  /** Always called when the effect leaves the scene (finished or stopped). */
  onRemove?: () => void
}

interface ActiveEffect {
  object: THREE.Object3D
  materials: THREE.ShaderMaterial[]
  duration: number
  elapsed: number
  /** Called every frame with progress 0..1 (persistent effects: 0). */
  tick?: (progress: number, dt: number) => void
  onComplete?: () => void
  onRemove?: () => void
  persistent: boolean
  done: boolean
}

const TRAIL_LENGTH = 7

export class VFXSystem {
  private scene: THREE.Scene
  private cameraProvider: (() => THREE.Camera) | null = null
  private effects: ActiveEffect[] = []
  private time = 0
  /** Global multiplier, tunable from the debug panel. */
  public intensity = 1.0
  /** Layered elemental spells (fire, thunder, wind, frost, tremor, growth; levels 1–3). */
  readonly spells = new SpellEffects(this)
  /** Sun / spotlight uniforms shared by reference with the terrain. */
  private sceneLight: Record<string, THREE.IUniform> = {}
  /**
   * One finished material per shader, never disposed: three.js drops a program when
   * its last material goes, which would recompile it (and stutter) on every cast.
   */
  private keepers = new Map<string, THREE.ShaderMaterial>()
  private warmUp: { frames: number; handles: VFXHandle[] } | null = null

  // Shared geometries (never disposed while the system lives)
  private geoAura = new THREE.CylinderGeometry(0.75, 0.9, 2.4, 40, 1, true).translate(0, 1.2, 0)
  private geoQuad = new THREE.PlaneGeometry(1, 1)
  private geoShell = new THREE.SphereGeometry(1, 32, 16)
  private geoGround = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2)
  private geoBeam = new THREE.CylinderGeometry(0.12, 0.12, 1, 16, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2)
  private geoSparkle: THREE.BufferGeometry

  constructor(scene: THREE.Scene) {
    this.scene = scene
    const n = 48
    const pos = new Float32Array(n * 3)
    const seed = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) {
      seed[i * 3] = Math.random() * Math.PI * 2
      seed[i * 3 + 1] = Math.random()
      seed[i * 3 + 2] = Math.random()
    }
    this.geoSparkle = new THREE.BufferGeometry()
    this.geoSparkle.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    this.geoSparkle.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3))
    // Particles move in the vertex shader — give the bounds room so they are never culled.
    this.geoSparkle.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.1, 0), 2.5)
  }

  /** Active render camera (billboards face it). */
  setCameraProvider(provider: () => THREE.Camera): void {
    this.cameraProvider = provider
  }

  /** Terrain uniforms (LandSystem) that light the solid spell pieces. */
  setSceneLightUniforms(uniforms: Record<string, THREE.IUniform> | undefined): void {
    if (!uniforms) return
    this.sceneLight = Object.fromEntries(
      Object.entries(uniforms).filter(([name]) => name.startsWith('uSun') || name.startsWith('uSpotlight')),
    )
  }

  /** Compile the spell shaders now by drawing them out of sight for a few frames. */
  warmUpSpells(): void {
    if (!this.warmUp) this.warmUp = { frames: 3, handles: this.spells.warmUp() }
  }

  // ── Building blocks (spells) ─────────────────────────────────────────────

  /** Run a timed effect built outside this class. */
  run(o: VFXRunOptions): VFXHandle {
    for (const m of o.materials) if (m.uniforms.uDuration) m.uniforms.uDuration.value = o.duration
    return this.add({ ...o, persistent: false })
  }

  material(o: VFXMaterialOptions): THREE.ShaderMaterial {
    const uniforms = { uDuration: { value: 1 }, ...o.uniforms }
    if (!o.lit) {
      const mat = this.makeMaterial(o.fragment, o.colors, uniforms, o.vertex)
      if (o.blending === 'normal') mat.blending = THREE.NormalBlending
      return mat
    }
    const mat = this.makeMaterial(
      `${litFragmentCommon}\n${LIGHTING_FRAGMENT_CHUNK}\n${o.fragment}`,
      o.colors,
      { ...THREE.UniformsLib.lights, ...sceneLightUniforms(), ...this.sceneLight, ...uniforms },
      `${LIGHTING_VERTEX_CHUNK}\n${litVertexCommon}\n${o.vertex}`,
    )
    mat.lights = true
    mat.blending = THREE.NormalBlending
    mat.transparent = o.translucent ?? false
    mat.depthWrite = true
    return mat
  }

  // ── Archetypes ───────────────────────────────────────────────────────────

  /** Rising aura around `at` (follows the object when given one). */
  chargeAura(at: THREE.Vector3 | THREE.Object3D, colors: VFXColors, duration = 0.8, scale = 1): VFXHandle {
    const mat = this.makeMaterial(auraFrag, colors)
    const mesh = new THREE.Mesh(this.geoAura, mat)
    mesh.scale.setScalar(scale)
    const follow = at instanceof THREE.Object3D ? at : null
    mesh.position.copy(follow ? follow.position : (at as THREE.Vector3))
    return this.add({
      object: mesh, materials: [mat], duration, persistent: false,
      tick: () => { if (follow) mesh.position.copy(follow.position) },
    })
  }

  /** Orb + trail travelling from → to along a shallow arc; `onArrive` fires on contact. */
  projectile(from: THREE.Vector3, to: THREE.Vector3, colors: VFXColors, duration = 0.35, onArrive?: () => void, size = 0.7): VFXHandle {
    const group = new THREE.Group()
    const mats: THREE.ShaderMaterial[] = []
    const orbs: THREE.Mesh[] = []
    for (let i = 0; i < TRAIL_LENGTH; i++) {
      const mat = this.makeMaterial(orbFrag, colors)
      mat.uniforms.uIntensity.value = this.intensity * (i === 0 ? 1 : 0.55 * (1 - i / TRAIL_LENGTH))
      const orb = new THREE.Mesh(this.geoQuad, mat)
      orb.scale.setScalar(size * (i === 0 ? 1 : 1 - i / (TRAIL_LENGTH + 2)))
      orb.renderOrder = 10 - i
      group.add(orb)
      orbs.push(orb)
      mats.push(mat)
    }
    const start = from.clone()
    const end = to.clone()
    const arc = Math.min(1.2, start.distanceTo(end) * 0.12)
    const pointAt = (t: number, out: THREE.Vector3) => {
      out.lerpVectors(start, end, t)
      out.y += Math.sin(t * Math.PI) * arc
      return out
    }
    const tmp = new THREE.Vector3()
    return this.add({
      object: group, materials: mats, duration, persistent: false, onComplete: onArrive,
      tick: (p) => {
        const cam = this.cameraProvider?.()
        orbs.forEach((orb, i) => {
          pointAt(Math.max(0, p - i * 0.045), tmp)
          orb.position.copy(tmp)
          if (cam) orb.quaternion.copy(cam.quaternion)
        })
      },
    })
  }

  /** Expanding shell + flash at `at`. */
  impactBurst(at: THREE.Vector3, colors: VFXColors, duration = 0.55, radius = 1.3): VFXHandle {
    const mat = this.makeMaterial(shellFrag, colors)
    const mesh = new THREE.Mesh(this.geoShell, mat)
    mesh.position.copy(at)
    return this.add({
      object: mesh, materials: [mat], duration, persistent: false,
      tick: (p) => mesh.scale.setScalar(0.2 + radius * (1 - Math.pow(1 - p, 3))),
    })
  }

  /** Ground shockwave centred on `at`. */
  areaRing(at: THREE.Vector3, colors: VFXColors, duration = 0.7, radius = 3.5): VFXHandle {
    const mat = this.makeMaterial(ringFrag, colors, { uMode: { value: 0 } })
    const mesh = new THREE.Mesh(this.geoGround, mat)
    mesh.position.copy(at)
    mesh.position.y += 0.06
    mesh.scale.setScalar(radius)
    return this.add({ object: mesh, materials: [mat], duration, persistent: false })
  }

  /** Spiralling sparkles rising around `at`. */
  healSparkle(at: THREE.Vector3 | THREE.Object3D, colors: VFXColors, duration = 1.0): VFXHandle {
    const mat = this.makeMaterial(sparkleFrag, colors, { uSize: { value: 140 } }, sparkleVertex)
    const points = new THREE.Points(this.geoSparkle, mat)
    const follow = at instanceof THREE.Object3D ? at : null
    points.position.copy(follow ? follow.position : (at as THREE.Vector3))
    return this.add({
      object: points, materials: [mat], duration, persistent: false,
      tick: () => { if (follow) points.position.copy(follow.position) },
    })
  }

  /** Energy beam from → to. */
  beam(from: THREE.Vector3, to: THREE.Vector3, colors: VFXColors, duration = 0.55, width = 1): VFXHandle {
    const mat = this.makeMaterial(beamFrag, colors)
    const mesh = new THREE.Mesh(this.geoBeam, mat)
    mesh.position.copy(from)
    mesh.lookAt(to)
    mesh.scale.set(width, width, Math.max(0.01, from.distanceTo(to)))
    return this.add({ object: mesh, materials: [mat], duration, persistent: false })
  }

  /** Persistent pulsing ring under `at` (call stop() to remove; moveTo() to retarget). */
  targetMarker(at: THREE.Vector3, colors: VFXColors, radius = 1.1): VFXHandle & { moveTo(p: THREE.Vector3, seconds?: number): void } {
    const mat = this.makeMaterial(ringFrag, colors, { uMode: { value: 1 } })
    const mesh = new THREE.Mesh(this.geoGround, mat)
    mesh.position.copy(at)
    mesh.position.y += 0.05
    mesh.scale.setScalar(radius)
    const from = mesh.position.clone()
    const goal = mesh.position.clone()
    let moveT = 1
    let moveDur = 0.3
    const handle = this.add({
      object: mesh, materials: [mat], duration: Infinity, persistent: true,
      tick: (_p, dt) => {
        if (moveT < 1) {
          moveT = Math.min(1, moveT + dt / moveDur)
          const e = moveT * moveT * (3 - 2 * moveT)
          mesh.position.lerpVectors(from, goal, e)
        }
      },
    })
    return Object.assign(handle, {
      moveTo: (p: THREE.Vector3, seconds = 0.3) => {
        from.copy(mesh.position)
        goal.copy(p)
        goal.y += 0.05
        moveDur = Math.max(0.01, seconds)
        moveT = 0
      },
    })
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  update(dt: number): void {
    this.time += dt
    if (this.warmUp && this.warmUp.frames-- <= 0 && this.warmUp.handles.length) {
      for (const h of this.warmUp.handles) h.stop()
      this.warmUp.handles = []
    }
    this.spells.update(dt)
    for (const fx of this.effects) {
      if (fx.done) continue
      fx.elapsed += dt
      const p = fx.persistent ? 0 : Math.min(1, fx.elapsed / fx.duration)
      for (const m of fx.materials) {
        m.uniforms.uTime.value = this.time
        m.uniforms.uProgress.value = p
      }
      fx.tick?.(p, dt)
      if (!fx.persistent && p >= 1) this.finish(fx, true)
    }
    if (this.effects.some(e => e.done)) this.effects = this.effects.filter(e => !e.done)
  }

  /** Remove every running effect (battle end, scene reset). Completion callbacks are not fired. */
  clear(): void {
    this.spells.clear()
    for (const fx of this.effects) this.finish(fx, false)
    this.effects = []
  }

  dispose(): void {
    this.clear()
    this.spells.dispose()
    for (const m of this.keepers.values()) m.dispose()
    this.keepers.clear()
    for (const g of [this.geoAura, this.geoQuad, this.geoShell, this.geoGround, this.geoBeam, this.geoSparkle]) g.dispose()
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private add(fx: Omit<ActiveEffect, 'elapsed' | 'done'>): VFXHandle {
    const effect: ActiveEffect = { ...fx, elapsed: 0, done: false }
    effect.object.renderOrder = Math.max(effect.object.renderOrder, 5)
    effect.object.frustumCulled = false
    this.scene.add(effect.object)
    effect.tick?.(0, 0)
    this.effects.push(effect)
    return {
      stop: () => this.finish(effect, false),
      get done() { return effect.done },
    }
  }

  private finish(fx: ActiveEffect, fireComplete: boolean): void {
    if (fx.done) return
    fx.done = true
    this.scene.remove(fx.object)
    for (const m of fx.materials) this.retire(m)
    fx.onRemove?.()
    if (fireComplete) {
      try { fx.onComplete?.() } catch (e) { console.warn('[VFX] onComplete failed', e) }
    }
  }

  /** Dispose a material, unless it is the first of its shader (kept as the keeper). */
  private retire(m: THREE.ShaderMaterial): void {
    const key = `${m.vertexShader}\n${m.fragmentShader}`
    if (this.keepers.has(key)) m.dispose()
    else this.keepers.set(key, m)
  }

  private makeMaterial(
    fragment: string,
    colors: VFXColors,
    extra: Record<string, THREE.IUniform> = {},
    vertex: string = vfxVertex,
  ): THREE.ShaderMaterial {
    const c1 = new THREE.Color(colors.color)
    const c2 = new THREE.Color(colors.color2 ?? 0xffffff)
    return new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: `${vfxCommon}\n${fragment}`,
      uniforms: {
        uTime: { value: this.time },
        uProgress: { value: 0 },
        uIntensity: { value: this.intensity },
        uColor: { value: c1 },
        uColor2: { value: c2 },
        ...extra,
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    })
  }
}
