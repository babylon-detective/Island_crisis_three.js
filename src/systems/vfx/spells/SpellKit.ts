/**
 * SpellKit — the building blocks the spell files compose (flames, bolts, wind,
 * ground decals, slabs, ice, vines). Each block is one draw call and returns a
 * VFXHandle. Shared geometries are built once and reused by every cast.
 */
import * as THREE from 'three'
import type { VFXColors, VFXHandle, VFXSystem } from '../VFXSystem'
import vfxVertex from '../../../shaders/vfx/vfx-vertex.glsl'
import flameVertex from '../../../shaders/vfx/spell-flame-vertex.glsl'
import flameFrag from '../../../shaders/vfx/spell-flame-fragment.glsl'
import boltVertex from '../../../shaders/vfx/spell-bolt-vertex.glsl'
import boltFrag from '../../../shaders/vfx/spell-bolt-fragment.glsl'
import windFrag from '../../../shaders/vfx/spell-wind-fragment.glsl'
import groundFrag from '../../../shaders/vfx/spell-ground-fragment.glsl'
import slabVertex from '../../../shaders/vfx/spell-slab-vertex.glsl'
import slabFrag from '../../../shaders/vfx/spell-slab-fragment.glsl'
import iceVertex from '../../../shaders/vfx/spell-ice-vertex.glsl'
import iceFrag from '../../../shaders/vfx/spell-ice-fragment.glsl'
import vineCurve from '../../../shaders/vfx/spell-vine-curve.glsl'
import vineVertexBody from '../../../shaders/vfx/spell-vine-vertex.glsl'
import thornVertexBody from '../../../shaders/vfx/spell-thorn-vertex.glsl'
import vineFrag from '../../../shaders/vfx/spell-vine-fragment.glsl'

const FLAME_MODES = { stream: 0, orbit: 1, gather: 2, burst: 3 } as const
export type FlameMode = keyof typeof FLAME_MODES

const TAU = Math.PI * 2
const rand = (min: number, max: number) => min + Math.random() * (max - min)
const v = <T>(value: T): THREE.IUniform<T> => ({ value })

export interface IceOptions {
  count: number
  duration: number
  /** Ring radius at the start and end of `closeTime`. */
  radius: number
  radiusTo?: number
  closeTime?: number
  height: [number, number]
  width: [number, number]
  /** Outward lean in radians (negative leans over the target). */
  tilt: [number, number]
  /** Seconds over which the crystals sprout. */
  stagger?: number
  /** Seconds until they burst apart (default: they sink away at the end). */
  shatterAt?: number
  alpha?: number
}

export interface VineOptions {
  count: number
  duration: number
  radius: number
  /** Top radius relative to `radius` (below 1 closes in over the target). */
  topRadius?: number
  height: [number, number]
  thickness: [number, number]
  /** Radians wound around the target. */
  curl: [number, number]
  growTime?: number
  stagger?: number
  /** Spikes per stem. */
  thorns?: number
  thornLength?: number
}

export class SpellKit {
  private readonly vfx: VFXSystem
  private readonly geometries = new Map<string, THREE.BufferGeometry>()

  constructor(vfx: VFXSystem) {
    this.vfx = vfx
  }

  dispose(): void {
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
  }

  // ── Existing archetypes the spells reuse ────────────────────────────────

  burst(at: THREE.Vector3, colors: VFXColors, duration: number, radius: number): VFXHandle {
    return this.vfx.impactBurst(at, colors, duration, radius)
  }

  ring(at: THREE.Vector3, colors: VFXColors, duration: number, radius: number): VFXHandle {
    return this.vfx.areaRing(at, colors, duration, radius)
  }

  // ── Glowing blocks ──────────────────────────────────────────────────────

  flame(mode: FlameMode, colors: VFXColors, o: {
    from?: THREE.Vector3; to: THREE.Vector3; duration: number; radius: number; size: number; count?: number
  }): VFXHandle {
    const count = o.count ?? 70
    const geo = this.geometry(`flame-${count}`, () => {
      const g = this.instanced(new THREE.PlaneGeometry(1, 1), count)
      return this.seeds(g, count)
    })
    return this.mesh(geo, o.duration, this.vfx.material({
      vertex: flameVertex, fragment: flameFrag, colors,
      uniforms: {
        uMode: v(FLAME_MODES[mode]), uFrom: v((o.from ?? o.to).clone()), uTo: v(o.to.clone()),
        uRadius: v(o.radius), uSize: v(o.size),
      },
    }))
  }

  /** One jagged bolt with branches. */
  bolt(from: THREE.Vector3, to: THREE.Vector3, colors: VFXColors, duration: number, width: number): VFXHandle {
    const geo = this.geometry('bolt', () => {
      const g = this.seeds(this.instanced(ribbon(36), 6), 6)
      const seeds = g.getAttribute('aSeed')
      for (let i = 0; i < 6; i++) seeds.setW(i, i === 0 ? 0 : 1) // first = main bolt
      return g
    })
    return this.mesh(geo, duration, this.boltMaterial(0, from, to, colors, 0.5, width))
  }

  /** Arcs circling `at` while they close in. */
  arcs(at: THREE.Vector3, colors: VFXColors, duration: number, radius: number, width: number): VFXHandle {
    const geo = this.geometry('arcs', () => this.seeds(this.instanced(ribbon(20), 9), 9))
    return this.mesh(geo, duration, this.boltMaterial(1, at, at, colors, radius, width))
  }

  private boltMaterial(mode: number, from: THREE.Vector3, to: THREE.Vector3, colors: VFXColors, radius: number, width: number) {
    return this.vfx.material({
      vertex: boltVertex, fragment: boltFrag, colors,
      uniforms: { uMode: v(mode), uFrom: v(from.clone()), uTo: v(to.clone()), uRadius: v(radius), uWidth: v(width) },
    })
  }

  /** Whirling funnel standing on `ground`; its width follows from → to over its life. */
  funnel(ground: THREE.Vector3, colors: VFXColors, duration: number, radius: [number, number], height: number): VFXHandle {
    const geo = this.geometry('funnel', () => new THREE.CylinderGeometry(1, 0.45, 1, 40, 12, true).translate(0, 0.5, 0))
    return this.mesh(geo, duration, this.windMaterial(0, colors), (m, p) => {
      m.position.copy(ground)
      const r = THREE.MathUtils.lerp(radius[0], radius[1], p * p)
      m.scale.set(r, height, r)
    })
  }

  /** A flat crescent flying from → to; `roll` banks it. */
  blade(from: THREE.Vector3, to: THREE.Vector3, colors: VFXColors, duration: number, size: number, roll: number): VFXHandle {
    // uv.y = 1 edge leads: −Z is forward, matching lookAt() on a mesh turned around.
    const geo = this.geometry('blade', () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).rotateY(Math.PI))
    const end = to.clone().addScaledVector(to.clone().sub(from).normalize(), 0.8)
    return this.mesh(geo, duration, this.windMaterial(1, colors), (m, p) => {
      m.position.lerpVectors(from, end, p)
      m.lookAt(end.x + (end.x - from.x), end.y + (end.y - from.y), end.z + (end.z - from.z))
      m.rotateZ(roll)
      m.scale.setScalar(size * (0.6 + 0.6 * p))
    })
  }

  private windMaterial(mode: number, colors: VFXColors) {
    return this.vfx.material({ vertex: vfxVertex, fragment: windFrag, colors, uniforms: { uMode: v(mode) } })
  }

  // ── Ground ──────────────────────────────────────────────────────────────

  /** Flat decal: dark cracks or a frost sheet. */
  decal(kind: 'cracks' | 'frost', ground: THREE.Vector3, colors: VFXColors, duration: number, radius: number): VFXHandle {
    const geo = this.geometry('decal', () => new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2))
    const mat = this.vfx.material({
      vertex: vfxVertex, fragment: groundFrag, colors, blending: 'normal',
      uniforms: { uMode: v(kind === 'cracks' ? 0 : 1), uCells: v(2 + radius * 1.2) },
    })
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -2
    mat.polygonOffsetUnits = -2
    return this.mesh(geo, duration, mat, m => {
      m.position.copy(ground)
      m.position.y += 0.04
      m.scale.setScalar(radius)
    })
  }

  /** Broken ground pieces between two radii, jolting up and down on their own rhythms. */
  slabs(ground: THREE.Vector3, colors: VFXColors, duration: number, inner: number, outer: number, amp: number): VFXHandle {
    const geo = this.geometry(`slabs-${inner}-${outer}`, () => brokenGround(inner, outer))
    return this.mesh(geo, duration, this.vfx.material({
      vertex: slabVertex, fragment: slabFrag, colors, lit: true, uniforms: { uAmp: v(amp) },
    }), m => m.position.copy(ground))
  }

  // ── Solid growths ───────────────────────────────────────────────────────

  ice(ground: THREE.Vector3, colors: VFXColors, o: IceOptions): VFXHandle {
    const a0 = new Float32Array(o.count * 4)
    const a1 = new Float32Array(o.count * 4)
    for (let i = 0; i < o.count; i++) {
      a0.set([((i + rand(-0.3, 0.3)) / o.count) * TAU, o.radius * rand(0.8, 1.15), rand(...o.height), rand(...o.width)], i * 4)
      a1.set([Math.random(), rand(...o.tilt), Math.random() * (o.stagger ?? 0.2), Math.random() * TAU], i * 4)
    }
    const geo = this.instanced(this.geometry('crystal', crystal), o.count)
    geo.setAttribute('aIce0', new THREE.InstancedBufferAttribute(a0, 4))
    geo.setAttribute('aIce1', new THREE.InstancedBufferAttribute(a1, 4))
    const alpha = o.alpha ?? 0.92
    return this.mesh(geo, o.duration, this.vfx.material({
      vertex: iceVertex, fragment: iceFrag, colors, lit: true, translucent: true,
      uniforms: {
        uRingFrom: v(1), uRingTo: v((o.radiusTo ?? o.radius) / o.radius), uRingTime: v(o.closeTime ?? 0.01),
        uShatterAt: v(o.shatterAt ?? -1), uAlpha: v(alpha),
      },
    }), m => m.position.copy(ground), true)
  }

  /** Stems (and their spikes) rising from the ground. */
  vines(ground: THREE.Vector3, colors: VFXColors, o: VineOptions): VFXHandle[] {
    const n = o.count
    const a0 = new Float32Array(n * 4)
    const a1 = new Float32Array(n * 4)
    for (let i = 0; i < n; i++) {
      a0.set([((i + rand(-0.25, 0.25)) / n) * TAU, o.radius * rand(0.85, 1.15), rand(...o.height), rand(...o.thickness)], i * 4)
      a1.set([Math.random(), rand(...o.curl) * (i % 2 ? 1 : -1), o.topRadius ?? 0.5, Math.random() * (o.stagger ?? 0.15)], i * 4)
    }
    const place = (m: THREE.Mesh) => m.position.copy(ground)
    const material = (vertexBody: string) => this.vfx.material({
      vertex: `${vineCurve}\n${vertexBody}`, fragment: vineFrag, colors, lit: true,
      uniforms: { uGrowTime: v(o.growTime ?? 0.55) },
    })

    const stems = this.instanced(this.geometry('stem', stem), n)
    stems.setAttribute('aVine0', new THREE.InstancedBufferAttribute(a0, 4))
    stems.setAttribute('aVine1', new THREE.InstancedBufferAttribute(a1, 4))
    const handles = [this.mesh(stems, o.duration, material(vineVertexBody), place, true)]

    const per = o.thorns ?? 0
    if (per > 0) {
      const t0 = new Float32Array(n * per * 4)
      const t1 = new Float32Array(n * per * 4)
      const t = new Float32Array(n * per * 3)
      const length = o.thornLength ?? 0.3
      for (let i = 0; i < n; i++) for (let j = 0; j < per; j++) {
        const k = i * per + j
        t0.set(a0.subarray(i * 4, i * 4 + 4), k * 4)
        t1.set(a1.subarray(i * 4, i * 4 + 4), k * 4)
        t.set([0.12 + 0.78 * ((j + Math.random() * 0.6) / per), j * 2.4 + Math.random(), length * rand(0.7, 1.2)], k * 3)
      }
      const spikes = this.instanced(this.geometry('spike', () => new THREE.ConeGeometry(1, 1, 5).translate(0, 0.5, 0)), n * per)
      spikes.setAttribute('aVine0', new THREE.InstancedBufferAttribute(t0, 4))
      spikes.setAttribute('aVine1', new THREE.InstancedBufferAttribute(t1, 4))
      spikes.setAttribute('aThorn', new THREE.InstancedBufferAttribute(t, 3))
      handles.push(this.mesh(spikes, o.duration, material(thornVertexBody), place, true))
    }
    return handles
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private geometry(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geometries.get(key)
    if (!g) this.geometries.set(key, g = build())
    return g
  }

  private mesh(
    geometry: THREE.BufferGeometry, duration: number, material: THREE.ShaderMaterial,
    tick?: (mesh: THREE.Mesh, progress: number) => void, ownsGeometry = false,
  ): VFXHandle {
    const mesh = new THREE.Mesh(geometry, material)
    return this.vfx.run({
      object: mesh, materials: [material], duration,
      tick: tick && (p => tick(mesh, p)),
      onRemove: ownsGeometry ? () => geometry.dispose() : undefined,
    })
  }

  /** Instanced copy sharing the base geometry's vertex attributes. */
  private instanced(base: THREE.BufferGeometry, count: number): THREE.InstancedBufferGeometry {
    const g = new THREE.InstancedBufferGeometry()
    g.setIndex(base.index)
    for (const name of Object.keys(base.attributes)) g.setAttribute(name, base.attributes[name])
    g.instanceCount = count
    return g
  }

  private seeds(g: THREE.InstancedBufferGeometry, count: number): THREE.InstancedBufferGeometry {
    const data = Float32Array.from({ length: count * 4 }, () => Math.random())
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(data, 4))
    return g
  }
}

// ── Geometry builders ──────────────────────────────────────────────────────

/** Strip for the bolt shader: position = (side, t, 0). */
function ribbon(segments: number): THREE.BufferGeometry {
  const pos: number[] = []
  const index: number[] = []
  for (let i = 0; i <= segments; i++) {
    pos.push(-1, i / segments, 0, 1, i / segments, 0)
    if (i < segments) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(index)
  return g
}

/** Tube for the vine shader: position = (cos, t, sin). */
function stem(): THREE.BufferGeometry {
  const rings = 26
  const sides = 7
  const pos: number[] = []
  const index: number[] = []
  for (let i = 0; i <= rings; i++) for (let j = 0; j <= sides; j++) {
    const a = (j / sides) * TAU
    pos.push(Math.cos(a), i / rings, Math.sin(a))
    if (i < rings && j < sides) {
      const k = i * (sides + 1) + j
      const up = k + sides + 1
      index.push(k, up, k + 1, k + 1, up, up + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(index)
  return g
}

/** Flat-shaded six-sided crystal, unit height. */
function crystal(): THREE.BufferGeometry {
  const profile = [new THREE.Vector2(0.75, 0), new THREE.Vector2(1, 0.6), new THREE.Vector2(0, 1)]
  const smooth = new THREE.LatheGeometry(profile, 6)
  const g = smooth.toNonIndexed()
  smooth.dispose()
  g.computeVertexNormals()
  g.deleteAttribute('uv')
  return g
}

/**
 * Ground between two radii broken into wedge-shaped prisms with shared, jittered
 * corners. Tops sit at y = 0; every vertex stores its piece's centre and seed.
 */
function brokenGround(inner: number, outer: number): THREE.BufferGeometry {
  const depth = 0.4
  const rings = Math.max(1, Math.round((outer - inner) / 0.6))
  const sectors = Math.max(7, Math.round((inner + outer) * 3.2))
  const corners: THREE.Vector2[][] = []
  for (let i = 0; i <= rings; i++) {
    const r = inner + ((outer - inner) * i) / rings
    const row: THREE.Vector2[] = []
    for (let j = 0; j < sectors; j++) {
      const a = ((j + rand(-0.32, 0.32)) / sectors) * TAU
      const rr = r === 0 ? 0 : r + rand(-0.2, 0.2)
      row.push(new THREE.Vector2(Math.cos(a) * rr, Math.sin(a) * rr))
    }
    corners.push(row)
  }

  const pos: number[] = []
  const nor: number[] = []
  const cen: number[] = []
  const seed: number[] = []
  const addPiece = (outline: THREE.Vector2[]) => {
    const c = outline.reduce((s, p) => s.add(p), new THREE.Vector2()).divideScalar(outline.length)
    const pts = outline.map(p => p.clone().sub(c).multiplyScalar(0.95).add(c)) // gaps = visible cracks
    const s = [Math.random(), Math.random(), Math.min(1, c.length() / outer)]
    const push = (x: number, y: number, z: number, n: THREE.Vector3) => {
      pos.push(x, y, z)
      nor.push(n.x, n.y, n.z)
      cen.push(c.x, -depth / 2, c.y)
      seed.push(...s)
    }
    const up = new THREE.Vector3(0, 1, 0)
    for (let i = 1; i < pts.length - 1; i++) for (const p of [pts[0], pts[i + 1], pts[i]]) push(p.x, 0, p.y, up)
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length]
      const n = new THREE.Vector3(q.y - p.y, 0, p.x - q.x).normalize()
      const quad: [THREE.Vector2, number][] = [[p, 0], [q, 0], [q, -depth], [p, 0], [q, -depth], [p, -depth]]
      for (const [k, y] of quad) push(k.x, y, k.y, n)
    })
  }

  for (let i = 0; i < rings; i++) for (let j = 0; j < sectors; j++) {
    const k = (j + 1) % sectors
    const [a, b, c, d] = [corners[i][j], corners[i][k], corners[i + 1][k], corners[i + 1][j]]
    if (inner === 0 && i === 0) addPiece([a, d, c].reverse())
    else if (Math.random() < 0.35) { addPiece([a, b, c]); addPiece([a, c, d]) }
    else addPiece([a, b, c, d])
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('aCenter', new THREE.Float32BufferAttribute(cen, 3))
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 3))
  return g
}
