import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { createItemGeometry, ItemBase } from './ItemSystem'
import { loadMaterialRegistry, getMaterialEntry, applyStandardEntry } from './MaterialRegistry'

// ============================================================================
// ITEM MODELS — one GLB per item under public/models/items/<id>.glb
//
// createItemObject() returns a Group at once holding the old coloured
// primitive; when the item's GLB has loaded (cached: fetched once, cloned per
// use) the primitive is swapped for the model. A missing GLB keeps the
// primitive. Models are re-centred on their bounding box and scaled so their
// largest side is MODEL_SIZE, so every caller keeps its existing scale and
// placement. Materials come from public/models/materials/materials.json
// (item_* names). GLBs are built by scripts/blender/items/build_items.py.
// ============================================================================

/** Largest dimension of a normalised model, matching the old primitives (~1.1). */
const MODEL_SIZE = 1.15

export interface ItemObjectOptions {
  /** Material for the primitive shown until (or instead of) the model. */
  primitiveMaterial: THREE.Material
  /** Add a glow of each material's own colour (world pickups read from afar). */
  emissiveBoost?: number
  /** Draw on top of everything (pickup showcase): no depth test, late renderOrder. */
  overlay?: boolean
  /** Called after the model replaced the primitive (e.g. to re-apply a highlight). */
  onModel?: (obj: THREE.Group) => void
}

const loader = new GLTFLoader()
const templates = new Map<string, Promise<THREE.Object3D | null>>()

function loadTemplate(url: string): Promise<THREE.Object3D | null> {
  let p = templates.get(url)
  if (!p) {
    p = Promise.all([loadMaterialRegistry(), loader.loadAsync(url)])
      .then(([, gltf]) => {
        const root = gltf.scene
        root.traverse(o => {
          const mesh = o as THREE.Mesh
          if (!mesh.isMesh) return
          mesh.castShadow = true
          mesh.receiveShadow = true
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const m of mats) applyStandardEntry(m, getMaterialEntry(m.name))
        })
        // Normalise: centre on the bounding box, largest side = MODEL_SIZE
        const box = new THREE.Box3().setFromObject(root)
        const size = box.getSize(new THREE.Vector3())
        const center = box.getCenter(new THREE.Vector3())
        const s = MODEL_SIZE / Math.max(size.x, size.y, size.z, 1e-4)
        const holder = new THREE.Group()
        root.position.sub(center)
        holder.add(root)
        holder.scale.setScalar(s)
        holder.userData.sharedGeometry = true
        return holder as THREE.Object3D
      })
      .catch(err => {
        console.warn(`📦 item model ${url} not loaded (${err?.message ?? err}); keeping primitive`)
        return null
      })
    templates.set(url, p)
  }
  return p
}

/** Start loading item models ahead of use (optional). */
export function preloadItemModels(defs: Iterable<Pick<ItemBase, 'model'>>): void {
  for (const d of defs) if (d.model) void loadTemplate(d.model)
}

/** Every material of an item object (primitive or model). */
export function itemMaterials(obj: THREE.Object3D): THREE.Material[] {
  const out: THREE.Material[] = []
  obj.traverse(o => {
    const m = (o as THREE.Mesh).material
    if (!m) return
    if (Array.isArray(m)) out.push(...m)
    else out.push(m)
  })
  return out
}

function styleClone(model: THREE.Object3D, opts: ItemObjectOptions): void {
  let order = 1000
  model.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const src = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const cloned = src.map(m => {
      const c = m.clone()
      if (opts.emissiveBoost && c instanceof THREE.MeshStandardMaterial) {
        // Glow in its own colour, on top of any authored emissive
        c.emissive.add(c.color.clone().multiplyScalar(opts.emissiveBoost))
      }
      if (opts.overlay) {
        c.transparent = true
        c.depthTest = false
        c.depthWrite = false
        if ("fog" in c) (c as THREE.MeshStandardMaterial).fog = false
      }
      return c
    })
    mesh.material = cloned.length === 1 ? cloned[0] : cloned
    if (opts.overlay) {
      // Opaque parts first, see-through parts (glass) last so liquids show through
      const seeThrough = cloned.some(c => c.opacity < 1)
      mesh.renderOrder = seeThrough ? 1100 + order : order
      order++
    }
  })
}

/**
 * The item's 3D object: a Group that shows the primitive immediately and the
 * GLB model once loaded. Dispose with disposeItemObject().
 */
export function createItemObject(def: Pick<ItemBase, 'shape' | 'model'>, opts: ItemObjectOptions): THREE.Group {
  const group = new THREE.Group()
  const primitive = new THREE.Mesh(createItemGeometry(def.shape), opts.primitiveMaterial)
  if (opts.overlay) primitive.renderOrder = 1000
  group.add(primitive)

  if (def.model) {
    void loadTemplate(def.model).then(template => {
      if (!template || group.userData.disposed) return
      const model = template.clone(true)
      styleClone(model, opts)
      // The primitive's material may have been tweaked by the caller (fade, highlight)
      const prim = opts.primitiveMaterial
      group.remove(primitive)
      primitive.geometry.dispose()
      prim.dispose()
      group.add(model)
      group.userData.hasModel = true
      opts.onModel?.(group)
    })
  }
  return group
}

/** Dispose an item object: its materials, and geometry unless shared with the model cache. */
export function disposeItemObject(obj: THREE.Object3D | null | undefined): void {
  if (!obj) return
  obj.userData.disposed = true
  obj.removeFromParent()
  obj.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    let shared = false
    for (let p: THREE.Object3D | null = mesh; p; p = p.parent) {
      if (p.userData.sharedGeometry) { shared = true; break }
    }
    if (!shared) mesh.geometry.dispose()
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) m.dispose()
  })
}
