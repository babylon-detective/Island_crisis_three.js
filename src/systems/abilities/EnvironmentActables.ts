/**
 * EnvironmentActables — level meshes that field abilities can act on.
 *
 * The level GLB's leafless trees (Tree_Bare.*) become `bare-tree`
 * interactables (Fire burns them, Growth heals the charred wood), and open
 * water gets `water-spot` interactables while the player aims an ability that
 * reacts to water (Frost forms a walkable ice block that melts away). Being
 * ordinary interactables, they share targeting, reactions, colliders and revert
 * timers with the rest of FieldInteractableSystem. See docs/ABILITY_SYSTEM.md.
 */
import * as THREE from 'three'
import type { CollisionSystem } from '../CollisionSystem'
import type { WaterSystem } from '../WaterSystem'
import type { DistanceLODSystem } from '../DistanceLODSystem'
import type { LocalLightSystem } from '../LocalLightSystem'
import { INTERACTABLE_KINDS, type FieldInteractableSystem, type Interactable } from './FieldInteractables'

const TREE_PATTERN = /^Tree_Bare(\.|_|$)/
const ENV_PREFIX = 'env-'
const WATER_PREFIX = 'fx-water-'
const CHAR_COLOR = new THREE.Color(0x1a1512)
const CHAR_DARK = new THREE.Color(0x070605)

interface TreeEntry {
  meshes: THREE.Mesh[]
  /** Original material per mesh, restored when the tree heals. */
  original: Map<THREE.Mesh, THREE.Material | THREE.Material[]>
  dropLight: (() => void) | null
}

export class EnvironmentActables {
  private trees = new Map<string, TreeEntry>()
  private charCache = new Map<THREE.Material, THREE.Material>()
  private waterSeq = 0

  constructor(
    private readonly field: FieldInteractableSystem,
    private readonly collision: CollisionSystem,
    private readonly water: WaterSystem,
    private readonly lod: DistanceLODSystem | null,
    private readonly lights: LocalLightSystem | null,
  ) {
    field.envLook = inst => this.applyLook(inst)
  }

  /** Wrap the level's leafless trees as `bare-tree` interactables. Returns the count. */
  registerLevel(levelRoot: THREE.Object3D): number {
    const box = new THREE.Box3()
    levelRoot.updateMatrixWorld(true)
    const nodes: THREE.Object3D[] = []
    levelRoot.traverse(o => {
      if (!TREE_PATTERN.test(o.name)) return
      // the outermost Tree_Bare node only (a Group may hold per-material meshes)
      if (o.parent && TREE_PATTERN.test(o.parent.name)) return
      nodes.push(o)
    })
    for (const node of nodes) {
      const meshes: THREE.Mesh[] = []
      node.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh) })
      if (!meshes.length) continue
      box.setFromObject(node)
      const c = box.getCenter(new THREE.Vector3())
      const id = ENV_PREFIX + node.name
      this.trees.set(id, { meshes, original: new Map(meshes.map(m => [m, m.material])), dropLight: null })
      this.field.spawn({ id, kind: 'bare-tree', x: c.x, z: c.z, y: box.min.y, data: { h: box.max.y - box.min.y } })
    }
    return this.trees.size
  }

  /** The level meshes behind an env interactable (dead tree), e.g. for the field highlighter. */
  meshesOf(id: string): THREE.Mesh[] | null {
    return this.trees.get(id)?.meshes ?? null
  }

  /** Ids of trees that are charred (or burning), for the save slot. */
  burnedIds(): string[] {
    return [...this.trees.keys()].filter(id => {
      const s = this.field.get(id)?.state
      return s === 'charred' || s === 'burning'
    })
  }

  /** Restore saved burn state: listed trees charred, every other tree intact. */
  applyBurned(ids: string[]): void {
    const set = new Set(ids)
    for (const id of this.trees.keys()) {
      const inst = this.field.get(id)
      if (!inst) continue
      const want = set.has(id) ? 'charred' : 'intact'
      if (inst.state !== want) this.field.setState(inst, want)
      inst.popT = 1
    }
  }

  /** Does `verb` react to open water (so target mode should offer water spots)? */
  reactsToWater(verb: string): boolean {
    return !!INTERACTABLE_KINDS['water-spot'].reactions[verb]
  }

  /**
   * Offer aim points on open water in front of the player: a small grid of
   * `water-spot` interactables, replacing the previous unused ones.
   */
  prepareWaterSpots(origin: THREE.Vector3, facing: THREE.Vector3, range: number): void {
    this.cleanupWaterSpots()
    const fx = facing.x, fz = facing.z
    const len = Math.hypot(fx, fz) || 1
    const dx = fx / len, dz = fz / len
    const ice = this.field.all().filter(i => i.id.startsWith(WATER_PREFIX) && i.state !== 'water')
    const spots: Array<{ x: number; z: number; y: number; d: number }> = []
    for (let d = 1.6; d <= range + 0.01; d += 1.6) {
      for (const lateral of [0, -1.7, 1.7]) {
        const x = origin.x + dx * d - dz * lateral
        const z = origin.z + dz * d + dx * lateral
        const w = this.water.sample(x, z)
        if (!w) continue
        const bed = this.collision.getGroundHeight(x, z, w.meanY + 0.05)
        if (!(bed < w.meanY - 0.25)) continue // shore / already frozen
        if (ice.some(i => Math.hypot(i.root.position.x - x, i.root.position.z - z) < 1.3)) continue
        spots.push({ x, z, y: w.meanY, d: Math.hypot(x - origin.x, z - origin.z) })
      }
    }
    spots.sort((a, b) => a.d - b.d)
    for (const s of spots.slice(0, 8)) {
      this.field.spawn({ id: `${WATER_PREFIX}${++this.waterSeq}`, kind: 'water-spot', x: s.x, z: s.z, y: s.y })
    }
  }

  /** Remove water spots that were offered but not frozen. */
  cleanupWaterSpots(): void {
    for (const inst of this.field.all()) {
      if (inst.id.startsWith(WATER_PREFIX) && inst.state === 'water') this.field.remove(inst.id)
    }
  }

  // ── Level-mesh look ──────────────────────────────────────────────────────

  private applyLook(inst: Interactable): void {
    const tree = this.trees.get(inst.id)
    if (!tree) return
    const charred = inst.state === 'charred' || inst.state === 'burning'
    for (const m of tree.meshes) {
      const orig = tree.original.get(m)!
      const next = charred ? this.charMaterial(orig) : orig
      if (this.lod) this.lod.replaceOriginalMaterial(m, next)
      else m.material = next
    }
    // A burning tree lights its surroundings
    if (inst.state === 'burning' && !tree.dropLight && this.lights) {
      const p = inst.root.position.clone()
      p.y += (inst.data.h ?? 5) * 0.4
      tree.dropLight = this.lights.addTransient(p, 0xff8a3a, 1.6, 12)
    } else if (inst.state !== 'burning' && tree.dropLight) {
      tree.dropLight()
      tree.dropLight = null
    }
  }

  /** A darkened clone that keeps sharing every other uniform (sway time, lights, fog…). */
  private charMaterial(orig: THREE.Material | THREE.Material[]): THREE.Material | THREE.Material[] {
    if (Array.isArray(orig)) return orig.map(m => this.charOne(m))
    return this.charOne(orig)
  }

  private charOne(m: THREE.Material): THREE.Material {
    const hit = this.charCache.get(m)
    if (hit) return hit
    let out: THREE.Material
    if ((m as THREE.ShaderMaterial).isShaderMaterial) {
      const src = m as THREE.ShaderMaterial
      const c = src.clone()
      for (const k of Object.keys(src.uniforms)) c.uniforms[k] = src.uniforms[k]
      if (c.uniforms.uWoodColor) c.uniforms.uWoodColor = { value: CHAR_COLOR.clone() }
      if (c.uniforms.uWoodDarkColor) c.uniforms.uWoodDarkColor = { value: CHAR_DARK.clone() }
      out = c
    } else if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
      const c = (m as THREE.MeshStandardMaterial).clone()
      c.color.copy(CHAR_COLOR)
      out = c
    } else {
      out = m
    }
    // DistanceLOD / sway look at these for their own clones
    out.userData = { ...m.userData, charred: true }
    // sway depth material etc. stay on the mesh; only the colour changes
    this.charCache.set(m, out)
    return out
  }
}
