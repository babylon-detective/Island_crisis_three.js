import * as THREE from 'three'
import { Octree } from 'three/examples/jsm/math/Octree.js'
import { Capsule } from 'three/examples/jsm/math/Capsule.js'
import { EnvElement, KIND_COLORS, parseEnvElement } from './EnvElement'

export interface GroundHit {
  y: number
  normal: THREE.Vector3
  element: EnvElement | null
}

export interface CapsuleContact {
  /** Push-out applied to the capsule (zero when there is no contact). */
  push: THREE.Vector3
  /** Combined contact normal (normalised push direction). */
  normal: THREE.Vector3
  hit: boolean
}

/**
 * Static collision geometry built from typed COL_* proxies.
 *
 * All proxies are triangulated into one octree (three's examples Octree, the
 * same structure the games_fps example uses for capsule-vs-world collision).
 * Ground probes are cast downward from a caller-supplied height, so multi-floor
 * interiors, roofs and canopies are never mistaken for the ground below them.
 */
export class CollisionWorld {
  readonly elements: EnvElement[] = []
  readonly errors: string[] = []
  private readonly octree = new Octree()
  private readonly triElement = new Map<THREE.Triangle, EnvElement>()
  private triangleCount = 0
  private debugGroup: THREE.Group | null = null

  private readonly _ray = new THREE.Ray()
  private readonly _hit = new THREE.Vector3()
  private readonly _normal = new THREE.Vector3()
  private readonly _capsule = new Capsule()
  private readonly _contact: CapsuleContact = { push: new THREE.Vector3(), normal: new THREE.Vector3(), hit: false }
  private readonly _tris: THREE.Triangle[] = []

  /** Build from proxy meshes (their world matrices must be up to date). */
  static fromMeshes(meshes: THREE.Mesh[]): CollisionWorld {
    const world = new CollisionWorld()
    for (const mesh of meshes) {
      const { element, error } = parseEnvElement(mesh)
      if (!element) { if (error) world.errors.push(error); continue }
      world.add(element)
    }
    world.octree.build()
    return world
  }

  private add(element: EnvElement): void {
    const mesh = element.object3d
    mesh.updateWorldMatrix(true, false)
    const geo = mesh.geometry
    const pos = geo.getAttribute('position')
    if (!pos) return
    const index = geo.getIndex()
    const count = index ? index.count : pos.count
    const m = mesh.matrixWorld
    const v = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(m)
    for (let i = 0; i + 2 < count; i += 3) {
      const tri = new THREE.Triangle(v(i), v(i + 1), v(i + 2))
      if (tri.getArea() < 1e-8) continue
      this.octree.addTriangle(tri)
      this.triElement.set(tri, element)
      this.triangleCount++
    }
    this.elements.push(element)
  }

  get triangles(): number { return this.triangleCount }

  /**
   * Highest walkable surface at or below fromY (within maxDrop).
   * Faces are tested two-sided; only surfaces with |normal.y| ≥ minNormalY count.
   */
  probeGround(x: number, z: number, fromY: number, maxDrop = 500, minNormalY = 0.5): GroundHit | null {
    const startY = Number.isFinite(fromY) ? fromY : this.octree.box!.max.y + 1
    this._ray.origin.set(x, startY, z)
    this._ray.direction.set(0, -1, 0)
    this._tris.length = 0
    this.octree.getRayTriangles(this._ray, this._tris)
    let best = -Infinity
    let bestTri: THREE.Triangle | null = null
    for (const t of this._tris) {
      if (!this._ray.intersectTriangle(t.a, t.b, t.c, false, this._hit)) continue
      const y = this._hit.y
      if (y <= best || startY - y > maxDrop) continue
      t.getNormal(this._normal)
      if (Math.abs(this._normal.y) < minNormalY) continue
      best = y
      bestTri = t
    }
    if (!bestTri) return null
    bestTri.getNormal(this._normal)
    if (this._normal.y < 0) this._normal.negate()
    return { y: best, normal: this._normal, element: this.triElement.get(bestTri) ?? null }
  }

  /**
   * Push a vertical capsule (centre position, total height incl. caps) out of the world.
   * Returns a shared result object — copy what you need before the next call.
   */
  resolveCapsule(center: THREE.Vector3, radius: number, height: number, iterations = 3): CapsuleContact {
    const half = Math.max(0, height * 0.5 - radius)
    this._capsule.start.set(center.x, center.y - half, center.z)
    this._capsule.end.set(center.x, center.y + half, center.z)
    this._capsule.radius = radius
    const c = this._contact
    c.push.set(0, 0, 0)
    c.hit = false
    for (let i = 0; i < iterations; i++) {
      const r = this.octree.capsuleIntersect(this._capsule)
      if (!r || r.depth < 1e-5) break
      const step = (r.normal as THREE.Vector3).multiplyScalar(r.depth)
      this._capsule.translate(step)
      c.push.add(step)
      c.hit = true
    }
    if (c.hit) c.normal.copy(c.push).normalize()
    else c.normal.set(0, 1, 0)
    return c
  }

  /** Wireframes of every proxy, coloured by kind. */
  getDebugGroup(): THREE.Group {
    if (this.debugGroup) return this.debugGroup
    const group = new THREE.Group()
    group.name = 'collision-world-debug'
    const mats = new Map<number, THREE.LineBasicMaterial>()
    for (const el of this.elements) {
      const color = KIND_COLORS[el.kind] ?? 0xffffff
      let mat = mats.get(color)
      if (!mat) { mat = new THREE.LineBasicMaterial({ color, depthTest: true }); mats.set(color, mat) }
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(el.object3d.geometry, 20), mat)
      el.object3d.updateWorldMatrix(true, false)
      edges.applyMatrix4(el.object3d.matrixWorld)
      edges.name = `dbg:${el.id}`
      group.add(edges)
    }
    this.debugGroup = group
    return group
  }

  /** One-line-per-kind load report. */
  report(): string {
    const counts = new Map<string, number>()
    for (const el of this.elements) counts.set(el.kind, (counts.get(el.kind) ?? 0) + 1)
    const kinds = [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
    return `${this.elements.length} colliders (${kinds}), ${this.triangleCount} triangles` +
      (this.errors.length ? `, ${this.errors.length} invalid` : '')
  }
}
