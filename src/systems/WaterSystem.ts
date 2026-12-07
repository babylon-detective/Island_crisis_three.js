import * as THREE from 'three'

export type WaterKind = 'ocean' | 'river' | 'lake' | 'pool'

export interface WaterBounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

export interface WaterVolume {
  id: string
  kind: WaterKind
  /** Mean (still) surface height in world units. */
  surfaceY: number
  /** XZ extent; undefined = infinite plane (ocean). */
  bounds?: WaterBounds
  /** Optional mesh used to confirm a point is really above water (rivers are rarely rectangular). */
  mesh?: THREE.Object3D
  /** Returns the animated surface offset at (x, z) relative to surfaceY. */
  waveFn?: (x: number, z: number) => number
  enabled: boolean
}

export interface WaterSample {
  volume: WaterVolume
  /** Still-water surface height. */
  meanY: number
  /** Animated surface height (mean + scaled wave offset). */
  surfaceY: number
}

export interface WaterConfig {
  followWaves: boolean
  /** 0 = float on mean level, 1 = ride the full visual wave. */
  waveInfluence: number
  bobAmplitude: number
  bobFrequency: number
}

/**
 * Central registry of swimmable water. Gameplay queries `sample(x, z)` instead
 * of hard-coding sea level, so the ocean, rivers and lakes share one code path.
 */
export class WaterSystem {
  public readonly config: WaterConfig = {
    followWaves: true,
    waveInfluence: 0.6,
    bobAmplitude: 0.06,
    bobFrequency: 1.1,
  }

  private volumes: WaterVolume[] = []
  private raycaster = new THREE.Raycaster()
  private rayOrigin = new THREE.Vector3()
  private static readonly DOWN = new THREE.Vector3(0, -1, 0)

  public register(volume: Omit<WaterVolume, 'enabled'> & { enabled?: boolean }): WaterVolume {
    this.unregister(volume.id)
    const v: WaterVolume = { enabled: true, ...volume }
    this.volumes.push(v)
    return v
  }

  public unregister(id: string): void {
    this.volumes = this.volumes.filter(v => v.id !== id)
  }

  public getVolumes(): readonly WaterVolume[] {
    return this.volumes
  }

  /** Register every mesh in `meshes` as a bounded water volume using its world AABB top. */
  public registerMeshes(meshes: THREE.Mesh[], kind: WaterKind = 'river'): void {
    const box = new THREE.Box3()
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false)
      box.setFromObject(mesh)
      if (box.isEmpty()) continue
      this.register({
        id: mesh.name || mesh.uuid,
        kind,
        surfaceY: box.max.y,
        bounds: { minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z },
        mesh,
      })
    }
  }

  /** Highest water surface covering (x, z), or null when on dry land. */
  public sample(x: number, z: number): WaterSample | null {
    let best: WaterSample | null = null
    for (const v of this.volumes) {
      if (!v.enabled) continue
      if (v.bounds && (x < v.bounds.minX || x > v.bounds.maxX || z < v.bounds.minZ || z > v.bounds.maxZ)) continue

      let meanY = v.surfaceY
      if (v.mesh) {
        const hitY = this.raycastSurface(v.mesh, x, z, v.surfaceY)
        if (hitY === null) continue
        meanY = hitY
      }

      const wave = this.config.followWaves && v.waveFn ? v.waveFn(x, z) * this.config.waveInfluence : 0
      const surfaceY = meanY + wave
      if (!best || surfaceY > best.surfaceY) best = { volume: v, meanY, surfaceY }
    }
    return best
  }

  private raycastSurface(mesh: THREE.Object3D, x: number, z: number, topY: number): number | null {
    this.rayOrigin.set(x, topY + 5, z)
    this.raycaster.set(this.rayOrigin, WaterSystem.DOWN)
    this.raycaster.far = 50
    const hits = this.raycaster.intersectObject(mesh, true)
    return hits.length > 0 ? hits[0].point.y : null
  }

  /** Small idle bob added on top of the surface (seconds-based). */
  public bobOffset(timeSeconds: number): number {
    return Math.sin(timeSeconds * Math.PI * 2 * this.config.bobFrequency) * this.config.bobAmplitude
  }
}

/**
 * Swim rules shared by the player (PlayerController) and NPCs (NPCSystem), so
 * everyone floats and swims the same way.
 */
export const SWIM_RULES = {
  /** Water depth (mean surface − seabed) needed to start swimming. */
  enterDepth: 1.3,
  /** Depth below which a swimmer stands up again (hysteresis). */
  exitDepth: 1.0,
  /** How far the feet hang below the animated surface while floating. */
  floatDepth: 1.35,
  /** NPC walk speed multiplier while swimming. */
  npcSpeedScale: 0.6,
} as const

/** Matches material/mesh names that represent swimmable water in level GLBs. */
export const WATER_NAME_PATTERN = /river|water|ocean|sea\b|lake|pond|pool/i
