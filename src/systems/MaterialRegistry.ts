import * as THREE from 'three'

// ============================================================================
// MATERIAL REGISTRY — public/models/materials/materials.json
//
// Maps Blender material names (case-insensitive) to a shader family and
// colour / limit overrides, so level and item GLBs share one tunable palette.
// GLSL stays in src/shaders; this file only decides which one a material uses.
// Art direction: no baked light — textures are albedo / emissive masks only.
// See docs/LIGHTING.md and .claude/agents/asset-pipeline.md.
// ============================================================================

export type MaterialShader = 'land' | 'sand' | 'concrete' | 'wood' | 'standard'

export interface MaterialEntry {
  shader: MaterialShader
  color?: string
  emissive?: string
  emissiveIntensity?: number
  metalness?: number
  roughness?: number
  opacity?: number
  maxMetalness?: number
  minRoughness?: number
}

interface RegistryFile {
  defaults?: Partial<MaterialEntry>
  materials?: Record<string, Partial<MaterialEntry>>
}

const REGISTRY_URL = '/models/materials/materials.json'

/** Used when the JSON can't be fetched: the legacy hard-coded mapping. */
const FALLBACK: RegistryFile = {
  defaults: { shader: 'standard', maxMetalness: 0.35, minRoughness: 0.45 },
  materials: {
    land: { shader: 'land' },
    sand: { shader: 'sand' },
    concrete: { shader: 'concrete' },
    wood: { shader: 'wood' },
  },
}

let registry: RegistryFile = FALLBACK
let loading: Promise<void> | null = null

/** Fetch the registry once (later calls share the same promise). */
export function loadMaterialRegistry(): Promise<void> {
  if (!loading) {
    loading = fetch(REGISTRY_URL)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((json: RegistryFile) => {
        registry = { defaults: { ...FALLBACK.defaults, ...json.defaults }, materials: json.materials ?? {} }
      })
      .catch(err => {
        console.warn(`🎨 materials.json not loaded (${err}); using built-in mapping`)
      })
  }
  return loading
}

/** The entry for a material name (defaults merged in). */
export function getMaterialEntry(name: string): MaterialEntry {
  const key = (name || '').toLowerCase()
  const own = registry.materials?.[key] ?? {}
  return { shader: 'standard', ...registry.defaults, ...own } as MaterialEntry
}

/**
 * Apply a 'standard' entry to a built-in material in place: colour / emissive
 * overrides, then the retro limits (no env map → cap metalness, floor roughness).
 */
export function applyStandardEntry(mat: THREE.Material, entry: MaterialEntry): void {
  if (!(mat instanceof THREE.MeshStandardMaterial)) return
  if (entry.color) mat.color.set(entry.color)
  if (entry.emissive) mat.emissive.set(entry.emissive)
  if (entry.emissiveIntensity !== undefined) mat.emissiveIntensity = entry.emissiveIntensity
  if (entry.metalness !== undefined) mat.metalness = entry.metalness
  if (entry.roughness !== undefined) mat.roughness = entry.roughness
  if (entry.opacity !== undefined && entry.opacity < 1) {
    mat.transparent = true
    mat.opacity = entry.opacity
    mat.depthWrite = false
  }
  const maxM = entry.maxMetalness ?? 0.35
  const minR = entry.minRoughness ?? 0.45
  if (mat.metalness > maxM) mat.metalness = maxM
  if (mat.roughness < minR) mat.roughness = minR
}
