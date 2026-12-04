import * as THREE from 'three'

/**
 * Typed collision metadata authored in Blender (scripts/blender/lib/ic_colliders)
 * and exported as glTF extras on every COL_* proxy. See docs/ENVIRONMENT_COLLISION_PLAN.md §2.
 */
export type EnvKind =
  | 'terrain' | 'floor' | 'platform' | 'roof'
  | 'stair' | 'ramp'
  | 'wall' | 'pillar' | 'rock' | 'prop'
  | 'trunk'

export type CollisionShape = 'box' | 'cylinder' | 'capsule' | 'convex' | 'mesh'

export type SurfaceMaterial =
  | 'grass' | 'dirt' | 'sand' | 'stone' | 'wood' | 'metal' | 'water' | 'ice' | 'foliage'

/** Open set; known tags: climbable, walkable-top, pushable, burnable, freezable, lash-anchor … */
export type EnvTag = string

export interface EnvElement {
  id: string
  kind: EnvKind
  shape: CollisionShape
  surface: SurfaceMaterial
  tags: ReadonlySet<EnvTag>
  /** Blender source object name (the visual mesh this proxy belongs to). */
  source: string
  /** Proxy mesh (hidden at runtime). */
  object3d: THREE.Mesh
  /** Fit parameters recorded by the generator (sizes, radius, …). */
  params: Record<string, unknown>
}

const KINDS: ReadonlySet<string> = new Set([
  'terrain', 'floor', 'platform', 'roof', 'stair', 'ramp', 'wall', 'pillar', 'rock', 'prop', 'trunk',
])

/** True when the mesh carries the ic_* collision contract. */
export function hasEnvMetadata(mesh: THREE.Object3D): boolean {
  return typeof mesh.userData?.ic_kind === 'string'
}

/** Parse a COL_* proxy's userData into an EnvElement, or null (with a reason) when invalid. */
export function parseEnvElement(mesh: THREE.Mesh): { element: EnvElement | null; error?: string } {
  const u = mesh.userData ?? {}
  if (!KINDS.has(u.ic_kind)) return { element: null, error: `${mesh.name}: unknown ic_kind ${JSON.stringify(u.ic_kind)}` }
  let params: Record<string, unknown> = {}
  if (typeof u.ic_params === 'string' && u.ic_params) {
    try { params = JSON.parse(u.ic_params) } catch { return { element: null, error: `${mesh.name}: bad ic_params JSON` } }
  }
  const tags = new Set<string>(
    String(u.ic_tags ?? '').split(',').map((t: string) => t.trim()).filter(Boolean),
  )
  return {
    element: {
      id: String(u.ic_id ?? mesh.name),
      kind: u.ic_kind as EnvKind,
      shape: (u.ic_shape ?? 'mesh') as CollisionShape,
      surface: (u.ic_surface ?? 'stone') as SurfaceMaterial,
      tags,
      source: String(u.ic_source ?? ''),
      object3d: mesh,
      params,
    },
  }
}

/** Debug colours per kind (matches the Blender viewport colours). */
export const KIND_COLORS: Record<EnvKind, number> = {
  wall: 0xe63333, pillar: 0xf27333, rock: 0x8c8c8c,
  floor: 0x33cc4d, platform: 0x33cc99, terrain: 0x1a7326,
  roof: 0x4d80e6, stair: 0xf2d91a, ramp: 0xd9bf33,
  trunk: 0x8c5926, prop: 0xb366cc,
}
