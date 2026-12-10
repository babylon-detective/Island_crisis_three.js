import * as THREE from 'three'
import { logger, LogModule } from './Logger'
import { HeightmapCollider } from './HeightmapCollider'
import { CollisionWorld } from './collision/CollisionWorld'

/** Ground under a point: height, up-facing normal and collider kind. */
export interface GroundSample {
  y: number
  normal: THREE.Vector3
  /** EnvKind of the proxy hit ('stair', 'ramp', 'terrain' …), 'platform' for boxes, 'water' for the ocean floor. */
  kind: string
}

export interface CollisionVolume {
  type: 'box' | 'sphere' | 'capsule'
  position: THREE.Vector3
  rotation: THREE.Euler
  dimensions: THREE.Vector3 // For box: width, height, depth; For sphere: radius, 0, 0; For capsule: radius, height, 0
}

export interface CollisionResult {
  hasCollision: boolean
  penetrationDepth: number
  normal: THREE.Vector3
  correctedPosition: THREE.Vector3
}

export interface CollidableObject {
  id: string
  mesh: THREE.Mesh
  collisionVolume: CollisionVolume
  isStatic: boolean // Static objects don't move when colliding
}

interface GroundHeightCache {
  x: number
  z: number
  height: number
  timestamp: number
}

interface LandMeshInfo {
  mesh: THREE.Mesh
  boundingBox: THREE.Box3
  priority: number // Higher priority = checked first
}

/** Axis-aligned wall / obstacle collider — blocks horizontal movement. */
export interface WallCollider {
  id: string
  box: THREE.Box3
  /** If true, also acts as a walkable surface (stairs, ramps). */
  walkable: boolean
}

export class CollisionSystem {
  private collidableObjects: Map<string, CollidableObject> = new Map()
  private landMeshes: LandMeshInfo[] = []
  private landMeshObjects: THREE.Mesh[] = []
  private heightmaps: HeightmapCollider[] = [] // Baked heightmap colliders for GLB models
  /** Implicit walkable floor at sea level (see OCEAN_LEVEL in main.ts). */
  private oceanFloorY = -2.0
  private oceanFloorActive = true
  private wallColliders: WallCollider[] = []     // AABB obstacles (trees, walls, buildings)
  /** Typed proxy geometry from the level GLB (ic_* contract). Replaces heightmap + AABB walls when set. */
  private world: CollisionWorld | null = null
  private readonly _worldCorrected = new THREE.Vector3()
  private readonly _worldNormal = new THREE.Vector3()
  private readonly _worldSample = new THREE.Vector3()
  private raycaster: THREE.Raycaster = new THREE.Raycaster()
  private tempVector: THREE.Vector3 = new THREE.Vector3()
  private tempVector2: THREE.Vector3 = new THREE.Vector3()
  private tempQuaternion: THREE.Quaternion = new THREE.Quaternion()
  private tempNormal: THREE.Vector3 = new THREE.Vector3()
  private tempBox: THREE.Box3 = new THREE.Box3()

  // Cached vectors for capsule collision (avoids per-frame allocations)
  private readonly _capsulePoints: THREE.Vector3[] = Array.from({ length: 7 }, () => new THREE.Vector3())
  private readonly _capsuleNormal: THREE.Vector3 = new THREE.Vector3()
  private readonly _capsuleCorrected: THREE.Vector3 = new THREE.Vector3()
  // Cached ray directions for point collision (static, never change)
  private static readonly RAY_DIRECTIONS: ReadonlyArray<THREE.Vector3> = [
    new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
    new THREE.Vector3(0, 1, 0),
  ]
  private readonly _ptColNormal: THREE.Vector3 = new THREE.Vector3()
  private readonly _ptColCorrected: THREE.Vector3 = new THREE.Vector3()
  private readonly _noColNormal: THREE.Vector3 = new THREE.Vector3(0, 1, 0)

  // Performance optimizations
  private groundHeightCache: Map<string, GroundHeightCache> = new Map()
  private cacheTimeout: number = 500 // Increased cache time to 500ms
  private lastCollisionCheck: number = 0
  private collisionCheckInterval: number = 32 // Reduced to 30fps collision checks
  private maxRaycastDistance: number = 200 // Increased to check land within 200 units
  private playerPosition: THREE.Vector3 = new THREE.Vector3()
  private lastPlayerPosition: THREE.Vector3 = new THREE.Vector3()
  private positionThreshold: number = 0.1 // Only update if player moved more than 0.1 units
  
  // ============================================================================
  // COLLISION HEIGHT OFFSET - ADJUST THIS TO MATCH LAND MESH SURFACE
  // ============================================================================
  // Increase this value to raise collision detection higher (positive = up)
  // Decrease this value to lower collision detection (negative = down)
  // Raycast already returns the actual surface intersection Y — no offset needed.
  // You can also adjust at runtime using: collisionSystem.setGroundHeightOffset(value)
  private groundHeightOffset: number = 0

  constructor() {
    logger.info(LogModule.COLLISION, 'CollisionSystem initialized with performance optimizations')
  }

  // ============================================================================
  // HEIGHTMAP REGISTRATION
  // ============================================================================

  /**
   * Register a pre-baked heightmap collider for fast ground-height queries.
   * Heightmaps are checked before raycasting against land meshes.
   */
  public setWorld(world: CollisionWorld | null): void {
    this.world = world
    this.groundHeightCache.clear()
    if (this.debugWireframeGroup) this.refreshDebugWireframes()
  }

  /** True when typed proxy colliders drive collision (multi-floor ground, capsule-vs-triangle walls). */
  public hasWorld(): boolean { return this.world !== null }

  public getWorld(): CollisionWorld | null { return this.world }

  public registerHeightmap(heightmap: HeightmapCollider): void {
    this.heightmaps.push(heightmap)
    logger.info(LogModule.COLLISION, `Registered heightmap "${heightmap.id}" (${heightmap.cols}×${heightmap.rows})`)
  }

  /**
   * Re-bake a specific heightmap by id (call after model transform changes).
   */
  public async rebakeHeightmap(id: string): Promise<boolean> {
    const hm = this.heightmaps.find(h => h.id === id)
    if (!hm) {
      console.warn(`⚠️ No heightmap with id "${id}" registered`)
      return false
    }
    // Clear ground height cache since bounds/values changed
    this.groundHeightCache.clear()
    return await hm.rebake()
  }

  /**
   * Re-bake all registered heightmaps (call after bulk transform changes).
   */
  public async rebakeAllHeightmaps(): Promise<void> {
    this.groundHeightCache.clear()
    for (const hm of this.heightmaps) {
      await hm.rebake()
    }
    logger.info(LogModule.COLLISION, `Re-baked ${this.heightmaps.length} heightmap(s)`)
  }

  // ============================================================================
  // WALL / OBSTACLE COLLIDERS (AABB)
  // ============================================================================

  /**
   * Register an axis-aligned bounding box as a wall/obstacle collider.
   * These block horizontal movement; if `walkable` is true the top surface
   * also acts as ground (stairs, ramps, platforms).
   */
  public registerWallCollider(collider: WallCollider): void {
    this.wallColliders.push(collider)
    this.groundHeightCache.clear()
    logger.debug(LogModule.COLLISION, `Registered wall collider "${collider.id}" walkable=${collider.walkable}`)
  }

  /** Remove a wall collider by id (dynamic obstacles: frozen pillars, pushed blocks…). */
  public unregisterWallCollider(id: string): boolean {
    const i = this.wallColliders.findIndex(w => w.id === id)
    if (i < 0) return false
    this.wallColliders.splice(i, 1)
    this.groundHeightCache.clear()
    return true
  }

  /**
   * Batch-register wall colliders from meshes.
   * Each mesh is converted to an AABB box.
   */
  public registerWallMeshes(meshes: THREE.Mesh[], walkable: boolean = false): void {
    for (const mesh of meshes) {
      mesh.updateMatrixWorld(true)
      const box = new THREE.Box3().setFromObject(mesh)
      this.wallColliders.push({
        id: mesh.name || mesh.userData?.id || `wall-${this.wallColliders.length}`,
        box,
        walkable,
      })
    }
    logger.info(LogModule.COLLISION, `Registered ${meshes.length} wall collider meshes (walkable=${walkable})`)
  }

  /** Get all wall colliders (for debug visualization). */
  public getWallColliders(): WallCollider[] {
    return this.wallColliders
  }

  // ============================================================================
  // OBJECT REGISTRATION
  // ============================================================================

  public registerObject(object: CollidableObject): void {
    this.collidableObjects.set(object.id, object)
    logger.debug(LogModule.COLLISION, `Registered collidable object: ${object.id}`)
  }

  public unregisterObject(id: string): void {
    this.collidableObjects.delete(id)
    logger.debug(LogModule.COLLISION, `Unregistered collidable object: ${id}`)
  }

  public registerLandMeshes(meshes: THREE.Mesh[]): void {
    console.log(`🏔️ CollisionSystem.registerLandMeshes() called with ${meshes.length} meshes`)
    
    // Filter out ocean meshes - only register actual land terrain
    // Note: Using imported model geometry directly - no separate collision meshes
    const landMeshes = meshes.filter(mesh => {
      const userData = mesh.userData
      // Include meshes that are explicitly marked as land
      const isLand = userData.type === 'land' || 
                     userData.landType === 'plane' || 
                     userData.landType === 'box' ||
                     userData.landType === 'sphere' ||
                     userData.landType === 'cylinder'
      
      return isLand
    })
    
    // Create optimized land mesh info with bounding boxes and priorities
    this.landMeshes = landMeshes.map(mesh => {
      const boundingBox = new THREE.Box3().setFromObject(mesh)
      let priority = 1
      
      // Store mesh info for debugging (one-time log)
      const size = boundingBox.getSize(new THREE.Vector3())
      console.log(`🏔️ Land mesh: ${mesh.userData.id} at (${mesh.position.x.toFixed(1)}, ${mesh.position.y.toFixed(1)}, ${mesh.position.z.toFixed(1)}) size: ${size.x.toFixed(1)}x${size.z.toFixed(1)}`)
      
      // Prioritize main terrain (usually at origin)
      if (mesh.userData.id === 'main-terrain') {
        priority = 10
      }
      // Prioritize larger meshes (more likely to be ground)
      else if (boundingBox.getSize(this.tempVector).x > 50) {
        priority = 5
      }
      
      return {
        mesh,
        boundingBox,
        priority
      }
    }).sort((a, b) => b.priority - a.priority) // Sort by priority (highest first)

    this.landMeshObjects = this.landMeshes.map(info => info.mesh)
    
    logger.info(LogModule.COLLISION, `Registered ${this.landMeshes.length} land meshes for collision detection`)
    
    // Log details about registered meshes for debugging
    this.landMeshes.forEach((info, index) => {
      logger.info(LogModule.COLLISION, `Land mesh ${index}: ${info.mesh.userData.id} (${info.mesh.userData.type}) priority=${info.priority} at (${info.mesh.position.x.toFixed(1)}, ${info.mesh.position.y.toFixed(1)}, ${info.mesh.position.z.toFixed(1)})`)
    })
    
    // Clear cache when land meshes change
    this.groundHeightCache.clear()
    
    if (this.landMeshes.length === 0) {
      logger.warn(LogModule.COLLISION, 'No land meshes registered! Player will fall through terrain.')
    }
  }

  /**
   * Append a single static mesh to the existing land-mesh list.
   * Use this when you want to add platform/structure meshes after the
   * terrain has already been registered via registerLandMeshes().
   */
  public addLandMesh(mesh: THREE.Mesh, priority: number = 3): void {
    const boundingBox = new THREE.Box3().setFromObject(mesh)
    this.landMeshes.push({ mesh, boundingBox, priority })
    this.landMeshObjects.push(mesh)
    this.groundHeightCache.clear()
    logger.debug(LogModule.COLLISION, `Added land mesh: ${mesh.userData.id ?? '(unnamed)'} at (${mesh.position.x.toFixed(1)}, ${mesh.position.y.toFixed(1)}, ${mesh.position.z.toFixed(1)})`)
  }

  /**
   * Refresh land meshes - update bounding boxes and clear cache
   * Call this when land meshes are modified (position, scale, etc.)
   */
  public refreshLandMeshes(): void {
    // Update bounding boxes for all registered land meshes
    this.landMeshes.forEach(info => {
      info.boundingBox.setFromObject(info.mesh)
    })
    
    // Clear cache to force recalculation
    this.groundHeightCache.clear()
    
    logger.info(LogModule.COLLISION, `Refreshed ${this.landMeshes.length} land meshes - updated bounding boxes and cleared cache`)
  }

  /**
   * Update land mesh bounding boxes and cache
   * Call this when land parameters change (elevation, roughness, etc.)
   */
  public updateLandMesh(meshId: string): void {
    const landMeshInfo = this.landMeshes.find(info => info.mesh.userData.id === meshId)
    if (landMeshInfo) {
      // Update bounding box for this specific mesh
      landMeshInfo.boundingBox.setFromObject(landMeshInfo.mesh)
      
      // Clear cache to force recalculation
      this.groundHeightCache.clear()
      
      logger.debug(LogModule.COLLISION, `Updated land mesh: ${meshId} - refreshed bounding box and cleared cache`)
    } else {
      logger.warn(LogModule.COLLISION, `Land mesh not found for update: ${meshId}`)
    }
  }

  // ============================================================================
  // COLLISION DETECTION
  // ============================================================================

  /**
   * Check collision for a specific object at a given position
   */
  public checkCollision(objectId: string, newPosition: THREE.Vector3): CollisionResult {
    const object = this.collidableObjects.get(objectId)
    if (!object) {
      return {
        hasCollision: false,
        penetrationDepth: 0,
        normal: new THREE.Vector3(0, 1, 0),
        correctedPosition: newPosition.clone()
      }
    }

    // Check collision with land
    const landCollision = this.checkLandCollision(object.collisionVolume, newPosition)
    
    // Check collision with other objects
    const objectCollision = this.checkObjectCollisions(objectId, object.collisionVolume, newPosition)

    // Combine results (prioritize land collision)
    if (landCollision.hasCollision) {
      return landCollision
    } else if (objectCollision.hasCollision) {
      return objectCollision
    }

    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: new THREE.Vector3(0, 1, 0),
      correctedPosition: newPosition.clone()
    }
  }

  /**
   * Check collision with land meshes (optimized)
   */
  private checkLandCollision(volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    if (this.world && volume.type === 'capsule') {
      return this.checkCapsuleWorldCollision(volume, position)
    }
    if (this.landMeshes.length === 0 && this.heightmaps.length === 0) {
      return {
        hasCollision: false,
        penetrationDepth: 0,
        normal: new THREE.Vector3(0, 1, 0),
        correctedPosition: position.clone()
      }
    }

    switch (volume.type) {
      case 'capsule':
        return this.checkCapsuleLandCollision(volume, position)
      case 'box':
        return this.checkBoxLandCollision(volume, position)
      case 'sphere':
        return this.checkSphereLandCollision(volume, position)
      default:
        return {
          hasCollision: false,
          penetrationDepth: 0,
          normal: new THREE.Vector3(0, 1, 0),
          correctedPosition: position.clone()
        }
    }
  }

  /**
   * Capsule vs typed proxy world: triangle push-out, plus the AABB wall colliders
   * that field interactables still register, plus the implicit ocean floor.
   */
  private checkCapsuleWorldCollision(volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    const radius = volume.dimensions.x
    const height = volume.dimensions.y
    const corrected = this._worldCorrected.copy(position)
    const normal = this._worldNormal.set(0, 0, 0)
    let hit = false

    const contact = this.world!.resolveCapsule(corrected, radius, height)
    if (contact.hit) {
      corrected.add(contact.push)
      normal.copy(contact.push)
      hit = true
    }

    // AABB wall colliders (interactables): sample bottom / centre / top spheres
    if (this.wallColliders.length > 0) {
      const half = height * 0.5 - radius
      for (const dy of [-half, 0, half]) {
        const p = this._worldSample.set(corrected.x, corrected.y + dy, corrected.z)
        const r = this.pushOutOfWallBoxes(p, radius)
        if (r) {
          corrected.x += r.x
          corrected.z += r.z
          normal.x += r.x
          normal.z += r.z
          hit = true
        }
      }
    }

    // Implicit ocean floor (disabled while swimming via withoutOceanFloor)
    if (this.oceanFloorActive) {
      const feet = corrected.y - height * 0.5
      if (feet < this.oceanFloorY) {
        const lift = this.oceanFloorY - feet
        corrected.y += lift
        normal.y += lift
        hit = true
      }
    }

    if (!hit) {
      return { hasCollision: false, penetrationDepth: 0, normal: this._noColNormal, correctedPosition: position }
    }
    const depth = normal.length()
    if (depth > 1e-9) normal.divideScalar(depth)
    else normal.set(0, 1, 0)
    return { hasCollision: true, penetrationDepth: depth, normal, correctedPosition: corrected }
  }

  private readonly _wallPush = new THREE.Vector3()

  /** Horizontal push-out of a sphere from non-walkable-top AABB wall colliders, or null. */
  private pushOutOfWallBoxes(point: THREE.Vector3, radius: number): THREE.Vector3 | null {
    let best = 0
    for (const wall of this.wallColliders) {
      const box = wall.box
      if (
        point.x + radius <= box.min.x || point.x - radius >= box.max.x ||
        point.z + radius <= box.min.z || point.z - radius >= box.max.z ||
        point.y - radius >= box.max.y || point.y + radius <= box.min.y
      ) continue
      if (wall.walkable && point.y >= box.max.y - radius) continue
      const pushes: [number, number, number][] = [
        [box.max.x - (point.x - radius), 1, 0],
        [(point.x + radius) - box.min.x, -1, 0],
        [box.max.z - (point.z - radius), 0, 1],
        [(point.z + radius) - box.min.z, 0, -1],
      ]
      let [d, nx, nz] = pushes[0]
      for (const q of pushes) if (q[0] < d) [d, nx, nz] = q
      if (d > best) {
        best = d
        this._wallPush.set(nx * d, 0, nz * d)
      }
    }
    return best > 0 ? this._wallPush : null
  }

  /**
   * Check capsule collision with land (improved with proper mesh collision)
   */
  private checkCapsuleLandCollision(volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    const radius = volume.dimensions.x
    const height = volume.dimensions.y
    const halfHeight = height * 0.5

    // Reuse cached check-point vectors instead of allocating new ones
    const cp = this._capsulePoints
    cp[0].set(position.x, position.y + halfHeight - radius, position.z) // top
    cp[1].set(position.x, position.y, position.z)                      // center
    cp[2].set(position.x, position.y - halfHeight + radius, position.z) // bottom
    cp[3].set(position.x + radius, position.y, position.z)             // +X
    cp[4].set(position.x - radius, position.y, position.z)             // -X
    cp[5].set(position.x, position.y, position.z + radius)             // +Z
    cp[6].set(position.x, position.y, position.z - radius)             // -Z

    let maxPenetration = 0
    this._capsuleNormal.set(0, 1, 0)
    let hasAnyCollision = false

    for (let i = 0; i < 7; i++) {
      const collision = this.checkPointCollision(cp[i], radius)
      if (collision.hasCollision && collision.penetrationDepth > maxPenetration) {
        maxPenetration = collision.penetrationDepth
        this._capsuleNormal.copy(collision.normal)
        hasAnyCollision = true
      }
    }

    if (hasAnyCollision) {
      this._capsuleCorrected.copy(position)
      this._capsuleCorrected.addScaledVector(this._capsuleNormal, maxPenetration)

      return {
        hasCollision: true,
        penetrationDepth: maxPenetration,
        normal: this._capsuleNormal,
        correctedPosition: this._capsuleCorrected
      }
    }

    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: this._noColNormal,
      correctedPosition: position
    }
  }

  /**
   * Check if a point collides with any land mesh
   */
  private checkPointCollision(point: THREE.Vector3, radius: number): CollisionResult {
    if (this.landMeshes.length === 0 && this.heightmaps.length === 0 && this.wallColliders.length === 0) {
      return {
        hasCollision: false,
        penetrationDepth: 0,
        normal: this._noColNormal,
        correctedPosition: point
      }
    }

    // First, try to get ground height using the existing method
    const groundHeight = this.getGroundHeightOptimized(point.x, point.z)
    
    // CRITICAL FIX: Check if point is below ground + radius (proper sphere collision)
    if (point.y < groundHeight + radius) {
      const penetration = (groundHeight + radius) - point.y
      this._ptColCorrected.copy(point)
      this._ptColCorrected.y = groundHeight + radius
      
      return {
        hasCollision: true,
        penetrationDepth: penetration,
        normal: this._noColNormal,
        correctedPosition: this._ptColCorrected
      }
    }

    // ── AABB wall / obstacle colliders ─────────────────────────────────────
    // Check all registered wall colliders for horizontal overlap.
    let bestPenetration = 0
    let hasWallCollision = false

    for (const wall of this.wallColliders) {
      const box = wall.box
      // Expand box by radius for sphere-vs-AABB test
      if (
        point.x + radius <= box.min.x || point.x - radius >= box.max.x ||
        point.z + radius <= box.min.z || point.z - radius >= box.max.z ||
        point.y          >= box.max.y || point.y - radius >= box.max.y ||
        point.y + radius <= box.min.y
      ) {
        continue // no overlap
      }

      // Walkable colliders: if the point is above the top surface, allow
      // standing on it — skip horizontal push, let ground probe handle Y.
      if (wall.walkable && point.y >= box.max.y - radius) {
        continue
      }

      // Compute shortest horizontal push-out direction
      const pushPosX = box.max.x - (point.x - radius) // push +X
      const pushNegX = (point.x + radius) - box.min.x  // push -X
      const pushPosZ = box.max.z - (point.z - radius)  // push +Z
      const pushNegZ = (point.z + radius) - box.min.z   // push -Z

      let minPush = pushPosX
      let nx = 1, nz = 0
      if (pushNegX < minPush) { minPush = pushNegX; nx = -1; nz = 0 }
      if (pushPosZ < minPush) { minPush = pushPosZ; nx = 0; nz = 1 }
      if (pushNegZ < minPush) { minPush = pushNegZ; nx = 0; nz = -1 }

      if (minPush > bestPenetration) {
        bestPenetration = minPush
        hasWallCollision = true
        this._ptColNormal.set(-nx, 0, -nz) // push away from box
        this._ptColCorrected.copy(point)
        this._ptColCorrected.x += -nx * minPush
        this._ptColCorrected.z += -nz * minPush
      }
    }

    // ── Cardinal-direction raycasts against land meshes ────────────────────
    const dirs = CollisionSystem.RAY_DIRECTIONS
    const allMeshes = this.landMeshes.map(info => info.mesh)

    for (const direction of dirs) {
      this.raycaster.set(point, direction)
      const intersects = this.raycaster.intersectObjects(allMeshes, true)

      for (const intersect of intersects) {
        const distance = intersect.distance
        if (distance <= radius) {
          const penetration = radius - distance
          if (penetration > bestPenetration) {
            bestPenetration = penetration
            hasWallCollision = true
            if (intersect.face) {
              this._ptColNormal.copy(intersect.face.normal)
              intersect.object.getWorldQuaternion(this.tempQuaternion)
              this._ptColNormal.applyQuaternion(this.tempQuaternion)
            } else {
              this._ptColNormal.copy(direction)
            }
            this._ptColCorrected.copy(point).addScaledVector(direction, penetration)
          }
        }
      }
    }

    if (hasWallCollision) {
      return {
        hasCollision: true,
        penetrationDepth: bestPenetration,
        normal: this._ptColNormal,
        correctedPosition: this._ptColCorrected
      }
    }

    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: this._noColNormal,
      correctedPosition: point
    }
  }

  /**
   * Check box collision with land (optimized)
   */
  private checkBoxLandCollision(volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    // Only check center point for performance
    const groundHeight = this.getGroundHeightOptimized(position.x, position.z)
    const halfHeight = volume.dimensions.y * 0.5
    const penetration = groundHeight - (position.y - halfHeight)

    if (penetration > 0) {
      const correctedPosition = position.clone()
      correctedPosition.y += penetration

      return {
        hasCollision: true,
        penetrationDepth: penetration,
        normal: new THREE.Vector3(0, 1, 0),
        correctedPosition
      }
    }

    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: new THREE.Vector3(0, 1, 0),
      correctedPosition: position.clone()
    }
  }

  /**
   * Check sphere collision with land (optimized)
   */
  private checkSphereLandCollision(volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    const radius = volume.dimensions.x
    const groundHeight = this.getGroundHeightOptimized(position.x, position.z)
    const penetration = groundHeight - (position.y - radius)

    if (penetration > 0) {
      const correctedPosition = position.clone()
      correctedPosition.y = groundHeight + radius // CRITICAL FIX: Set absolute position at ground level

      return {
        hasCollision: true,
        penetrationDepth: penetration,
        normal: new THREE.Vector3(0, 1, 0),
        correctedPosition
      }
    }

    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: new THREE.Vector3(0, 1, 0),
      correctedPosition: position.clone()
    }
  }

  /**
   * Check collisions with other objects
   */
  private checkObjectCollisions(objectId: string, volume: CollisionVolume, position: THREE.Vector3): CollisionResult {
    // TODO: Implement object-to-object collision detection
    // For now, return no collision
    return {
      hasCollision: false,
      penetrationDepth: 0,
      normal: new THREE.Vector3(0, 1, 0),
      correctedPosition: position.clone()
    }
  }

  // ============================================================================
  // OPTIMIZED GROUND HEIGHT CALCULATION
  // ============================================================================

  /**
   * Get ground height using raycasting for exact mesh surface detection
   * CRITICAL: Only uses top surface intersections (highest Y value)
   * Uses mesh world matrix to ensure correct coordinate transformation
   */
  private getGroundHeightOptimized(x: number, z: number): number {
    const floor = this.oceanFloorActive ? this.oceanFloorY : -Infinity
    if (this.landMeshes.length === 0 && this.heightmaps.length === 0) {
      return floor
    }

    // ── 0. Check cache first (only the default, ocean-floored query is cached) ──
    const now = performance.now()
    const cacheKey = `${Math.round(x * 10)}_${Math.round(z * 10)}`
    if (this.oceanFloorActive) {
      const cached = this.groundHeightCache.get(cacheKey)
      if (cached && (now - cached.timestamp) < this.cacheTimeout) {
        return cached.height
      }
    }

    let maxGroundHeight = floor // Start with ocean surface level (or nothing)

    // ── 1. Check baked heightmaps first (O(1) per heightmap) ──
    for (const hm of this.heightmaps) {
      const h = hm.getHeight(x, z)
      if (h !== null && h > maxGroundHeight) {
        maxGroundHeight = h
      }
    }
    
    // ── 2. Check raycasted land meshes ──
    
    // Use raycasting to get exact surface height at this point
    const allMeshes = this.landMeshObjects
    
    // Find the highest bounding box to start raycast from
    let highestY = floor
    for (const info of this.landMeshes) {
      const boundingBox = info.boundingBox
      if (x >= boundingBox.min.x && x <= boundingBox.max.x &&
          z >= boundingBox.min.z && z <= boundingBox.max.z) {
        highestY = Math.max(highestY, boundingBox.max.y)
      }
    }
    
    // If we found a mesh in bounds, raycast down to get exact surface
    if (highestY > floor) {
      // Cast from well above the mesh to ensure we hit the top surface
      const rayStartY = Math.max(highestY + 200, 500)
      this.tempVector.set(x, rayStartY, z)
      this.tempVector2.set(0, -1, 0) // Cast straight down
      
      this.raycaster.set(this.tempVector, this.tempVector2)
      const intersects = this.raycaster.intersectObjects(allMeshes, true)
      
      if (intersects.length > 0) {
        let topIntersection: THREE.Intersection | null = null
        let bestY = -Infinity
        
        for (const intersect of intersects) {
          const worldY = intersect.point.y
          
          // Check if this is a top surface (normal pointing up)
          let isTopSurface = true
          if (intersect.face) {
            const worldNormal = this.tempNormal.copy(intersect.face.normal)
            if (intersect.object instanceof THREE.Mesh) {
              intersect.object.getWorldQuaternion(this.tempQuaternion)
              worldNormal.applyQuaternion(this.tempQuaternion)
            }
            isTopSurface = worldNormal.y > 0.5
          }
          
          if (isTopSurface && worldY > bestY) {
            bestY = worldY
            topIntersection = intersect
          }
        }
        
        if (topIntersection) {
          maxGroundHeight = topIntersection.point.y
        } else {
          for (const intersect of intersects) {
            if (intersect.point.y > maxGroundHeight) {
              maxGroundHeight = intersect.point.y
            }
          }
        }
      } else {
        // Fallback to bounding box if raycast fails
        for (const info of this.landMeshes) {
          const boundingBox = info.boundingBox
          if (x >= boundingBox.min.x && x <= boundingBox.max.x &&
              z >= boundingBox.min.z && z <= boundingBox.max.z) {
            maxGroundHeight = Math.max(maxGroundHeight, boundingBox.max.y)
          }
        }
      }
    }
    
    // ── 3. Check walkable wall colliders (stairs, ramps, platforms) ──
    for (const wall of this.wallColliders) {
      if (!wall.walkable) continue
      const box = wall.box
      if (x >= box.min.x && x <= box.max.x && z >= box.min.z && z <= box.max.z) {
        if (box.max.y > maxGroundHeight) {
          maxGroundHeight = box.max.y
        }
      }
    }

    const result = maxGroundHeight + this.groundHeightOffset
    if (!this.oceanFloorActive) return result

    // ── 3. Write to cache ──
    this.groundHeightCache.set(cacheKey, { x, z, height: result, timestamp: now })
    // Prune cache periodically to avoid unbounded growth
    if (this.groundHeightCache.size > 200) {
      const cutoff = now - this.cacheTimeout
      for (const [k, v] of this.groundHeightCache) {
        if (v.timestamp < cutoff) this.groundHeightCache.delete(k)
      }
    }

    return result
  }

  /**
   * Clean up old cache entries
   */
  private cleanupCache(): void {
    const now = performance.now()
    for (const [key, entry] of this.groundHeightCache.entries()) {
      if ((now - entry.timestamp) > this.cacheTimeout * 2) {
        this.groundHeightCache.delete(key)
      }
    }
  }

  // ============================================================================
  // UTILITY METHODS
  // ============================================================================

  /**
   * Update all dynamic objects (apply gravity, resolve collisions) - optimized
   */
  public updateDynamicObjects(deltaTime: number): void {
    const now = performance.now()
    
    // Throttle collision checks for better performance
    if (now - this.lastCollisionCheck < this.collisionCheckInterval) {
      return
    }
    
    this.lastCollisionCheck = now

    for (const [id, object] of this.collidableObjects) {
      // Skip player - player controller handles its own physics
      if (id === 'player') {
        continue
      }
      
      if (!object.isStatic) {
        // Apply gravity
        const currentPosition = object.mesh.position.clone()
        currentPosition.y -= 9.81 * deltaTime // Simple gravity

        // Check collision and correct position
        const collision = this.checkCollision(id, currentPosition)
        
        if (collision.hasCollision) {
          object.mesh.position.copy(collision.correctedPosition)
        } else {
          object.mesh.position.copy(currentPosition)
        }
      }
    }
  }

  /**
   * Update player position for optimization
   */
  public updatePlayerPosition(position: THREE.Vector3): void {
    this.lastPlayerPosition.copy(this.playerPosition)
    this.playerPosition.copy(position)
  }

  /**
   * Check if player has moved significantly enough to warrant collision checks
   */
  public shouldCheckCollision(): boolean {
    return this.playerPosition.distanceTo(this.lastPlayerPosition) > this.positionThreshold
  }

  /**
   * Create a debug wireframe for a collision volume
   */
  public createDebugWireframe(volume: CollisionVolume, color: number = 0x00ff00): THREE.Object3D {
    let geometry: THREE.BufferGeometry

    switch (volume.type) {
      case 'capsule':
        // Create capsule wireframe (cylinder + 2 spheres)
        const group = new THREE.Group()
        
        // Cylinder body
        const cylinderGeometry = new THREE.CylinderGeometry(
          volume.dimensions.x, // radius
          volume.dimensions.x, // radius
          volume.dimensions.y - volume.dimensions.x * 2, // height minus sphere caps
          8, 1, true
        )
        const cylinderWireframe = new THREE.WireframeGeometry(cylinderGeometry)
        const cylinderMesh = new THREE.LineSegments(cylinderWireframe, new THREE.LineBasicMaterial({ color }))
        group.add(cylinderMesh)

        // Top sphere cap
        const topSphereGeometry = new THREE.SphereGeometry(volume.dimensions.x, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2)
        const topSphereWireframe = new THREE.WireframeGeometry(topSphereGeometry)
        const topSphereMesh = new THREE.LineSegments(topSphereWireframe, new THREE.LineBasicMaterial({ color }))
        topSphereMesh.position.y = (volume.dimensions.y - volume.dimensions.x * 2) * 0.5
        group.add(topSphereMesh)

        // Bottom sphere cap
        const bottomSphereGeometry = new THREE.SphereGeometry(volume.dimensions.x, 8, 4, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2)
        const bottomSphereWireframe = new THREE.WireframeGeometry(bottomSphereGeometry)
        const bottomSphereMesh = new THREE.LineSegments(bottomSphereWireframe, new THREE.LineBasicMaterial({ color }))
        bottomSphereMesh.position.y = -(volume.dimensions.y - volume.dimensions.x * 2) * 0.5
        group.add(bottomSphereMesh)

        return group

      case 'box':
        geometry = new THREE.BoxGeometry(volume.dimensions.x, volume.dimensions.y, volume.dimensions.z)
        break

      case 'sphere':
        geometry = new THREE.SphereGeometry(volume.dimensions.x, 8, 6)
        break

      default:
        geometry = new THREE.BoxGeometry(1, 1, 1)
    }

    const wireframe = new THREE.WireframeGeometry(geometry)
    const mesh = new THREE.LineSegments(wireframe, new THREE.LineBasicMaterial({ color }))
    
    return mesh
  }

  /**
   * Get all registered objects
   */
  public getObjects(): Map<string, CollidableObject> {
    return this.collidableObjects
  }

  /**
   * Clear all registered objects
   */
  public clear(): void {
    this.collidableObjects.clear()
    this.landMeshes = []
    this.groundHeightCache.clear()
    logger.info(LogModule.COLLISION, 'CollisionSystem cleared')
  }

  /**
   * Set ground height offset to adjust collision detection height
   * @param offset Positive values raise collision, negative values lower it
   */
  public setGroundHeightOffset(offset: number): void {
    this.groundHeightOffset = offset
    logger.info(LogModule.COLLISION, `Ground height offset set to ${offset.toFixed(2)}`)
  }

  /**
   * Get current ground height offset
   */
  public getGroundHeightOffset(): number {
    return this.groundHeightOffset
  }

  /**
   * Get performance statistics
   */
  public getPerformanceStats(): object {
    return {
      registeredObjects: this.collidableObjects.size,
      landMeshes: this.landMeshes.length,
      heightmaps: this.heightmaps.length,
      wallColliders: this.wallColliders.length,
      wallCollidersWalkable: this.wallColliders.filter(w => w.walkable).length,
      cacheSize: this.groundHeightCache.size,
      cacheTimeout: this.cacheTimeout,
      collisionCheckInterval: this.collisionCheckInterval,
      maxRaycastDistance: this.maxRaycastDistance,
      groundHeightOffset: this.groundHeightOffset
    }
  }

  /**
   * Get registered land meshes for debugging
   */
  public getLandMeshes(): LandMeshInfo[] {
    return this.landMeshes.map(info => ({
      mesh: info.mesh,
      boundingBox: info.boundingBox.clone(),
      priority: info.priority
    }))
  }

  /**
   * Get ground height at position (public wrapper for debugging)
   */
  public getGroundHeight(x: number, z: number, fromY?: number): number {
    if (this.world) return this.getGroundHeightWorld(x, z, fromY ?? Infinity)
    return this.getGroundHeightOptimized(x, z)
  }

  /** Terrain height without the implicit ocean floor (-Infinity over open sea). */
  public getSeabedHeight(x: number, z: number, fromY?: number): number {
    return this.withoutOceanFloor(() => this.getGroundHeight(x, z, fromY))
  }

  /**
   * Highest walkable surface at or below fromY. Passing the caller's feet +
   * max step height makes interiors and multi-floor buildings work: roofs and
   * upper floors above the caller are ignored. With no fromY (Infinity) this is
   * the top-most surface, like the legacy heightmap.
   */
  private getGroundHeightWorld(x: number, z: number, fromY: number): number {
    return this.groundHitWorld(x, z, fromY, false)
  }

  /**
   * Ground surface under (x, z) at or below fromY, with its normal and the
   * collider kind (stair / ramp / terrain …). Same sources and max as
   * getGroundHeight. Returns a shared object — copy what you need. Null when
   * there is no ground at all (open sea with the ocean floor disabled).
   */
  public getGroundHit(x: number, z: number, fromY?: number): GroundSample | null {
    const from = fromY ?? Infinity
    if (this.world) {
      const y = this.groundHitWorld(x, z, from, true)
      return Number.isFinite(y) ? this._groundSample : null
    }
    const y = this.getGroundHeightOptimized(x, z)
    if (!Number.isFinite(y)) return null
    // Heightmap path: estimate the normal by central differences
    const e = 0.25
    const hx0 = this.getGroundHeightOptimized(x - e, z), hx1 = this.getGroundHeightOptimized(x + e, z)
    const hz0 = this.getGroundHeightOptimized(x, z - e), hz1 = this.getGroundHeightOptimized(x, z + e)
    const s = this._groundSample
    s.y = y
    s.kind = 'terrain'
    if ([hx0, hx1, hz0, hz1].every(Number.isFinite)) {
      s.normal.set(-(hx1 - hx0) / (2 * e), 1, -(hz1 - hz0) / (2 * e)).normalize()
    } else {
      s.normal.set(0, 1, 0)
    }
    return s
  }

  private readonly _groundSample: GroundSample = { y: 0, normal: new THREE.Vector3(0, 1, 0), kind: 'terrain' }

  private groundHitWorld(x: number, z: number, fromY: number, fill: boolean): number {
    let best = this.oceanFloorActive ? this.oceanFloorY : -Infinity
    let kind: string = 'water'
    const s = this._groundSample
    if (fill) s.normal.set(0, 1, 0)
    const hit = this.world!.probeGround(x, z, fromY)
    if (hit && hit.y > best) {
      best = hit.y
      kind = hit.element?.kind ?? 'terrain'
      if (fill) s.normal.copy(hit.normal)
    }

    for (const hm of this.heightmaps) {
      const h = hm.getHeight(x, z)
      if (h !== null && h <= fromY && h > best) {
        best = h
        kind = 'terrain'
        if (fill) {
          // Baked terrain has no normals: central differences
          const e = 0.25
          const hx0 = hm.getHeight(x - e, z), hx1 = hm.getHeight(x + e, z)
          const hz0 = hm.getHeight(x, z - e), hz1 = hm.getHeight(x, z + e)
          if (hx0 !== null && hx1 !== null && hz0 !== null && hz1 !== null) {
            s.normal.set(-(hx1 - hx0) / (2 * e), 1, -(hz1 - hz0) / (2 * e)).normalize()
          } else {
            s.normal.set(0, 1, 0)
          }
        }
      }
    }
    for (const wall of this.wallColliders) {
      if (!wall.walkable) continue
      const b = wall.box
      if (x >= b.min.x && x <= b.max.x && z >= b.min.z && z <= b.max.z && b.max.y <= fromY && b.max.y > best) {
        best = b.max.y
        kind = 'platform'
        if (fill) s.normal.set(0, 1, 0)
      }
    }
    // Extra land meshes (debug climb cubes etc.) — cast down from fromY
    if (this.landMeshObjects.length > 0) {
      const startY = Number.isFinite(fromY) ? fromY : 500
      this.tempVector.set(x, startY, z)
      this.tempVector2.set(0, -1, 0)
      this.raycaster.set(this.tempVector, this.tempVector2)
      for (const i of this.raycaster.intersectObjects(this.landMeshObjects, true)) {
        if (i.point.y > best) {
          best = i.point.y
          kind = 'platform'
          if (fill) {
            if (i.face) s.normal.copy(i.face.normal).transformDirection(i.object.matrixWorld)
            else s.normal.set(0, 1, 0)
            if (s.normal.y < 0) s.normal.negate()
          }
        }
        break
      }
    }
    const y = best + this.groundHeightOffset
    if (fill) { s.y = y; s.kind = kind }
    return y
  }

  /**
   * Run collision queries with the implicit ocean-surface floor disabled, so a
   * swimming body can sink below sea level. Not re-entrant-safe by design: the
   * previous state is always restored.
   */
  public withoutOceanFloor<T>(fn: () => T): T {
    const prev = this.oceanFloorActive
    this.oceanFloorActive = false
    try { return fn() } finally { this.oceanFloorActive = prev }
  }

  /**
   * Fallback ground height detection using bounding boxes
   */
  public getGroundHeightFallback(x: number, z: number): number {
    if (this.landMeshes.length === 0) {
      return -4.0
    }

    let groundHeight = -4.0 // Default to sea level
    let closestDistance = Infinity
    let closestMesh = null
    
    // Check each land mesh's bounding box
    for (const info of this.landMeshes) {
      const mesh = info.mesh
      const boundingBox = info.boundingBox
      
      // Calculate distance to mesh center for better fallback
      const center = new THREE.Vector3()
      boundingBox.getCenter(center)
      const distance = new THREE.Vector3(x, 0, z).distanceTo(new THREE.Vector3(center.x, 0, center.z))
      
      if (distance < closestDistance) {
        closestDistance = distance
        closestMesh = mesh
      }
      
      // Check if point is within this mesh's X-Z bounds
      if (x >= boundingBox.min.x && x <= boundingBox.max.x &&
          z >= boundingBox.min.z && z <= boundingBox.max.z) {
        
        // For plane meshes, the ground height is the mesh's Y position
        if (mesh.userData.landType === 'plane') {
          groundHeight = Math.max(groundHeight, mesh.position.y)
        }
        // For other types, use the bottom of the bounding box
        else {
          groundHeight = Math.max(groundHeight, boundingBox.min.y)
        }
      }
    }
    
    // If we're outside all bounds, use the closest mesh as reference
    if (groundHeight === -4.0 && closestMesh) {
      const boundingBox = this.landMeshes.find(info => info.mesh === closestMesh)?.boundingBox
      if (boundingBox) {
        // Use the mesh's Y position as a reasonable fallback
        groundHeight = closestMesh.position.y
        // logger.debug(LogModule.COLLISION, `Using closest mesh fallback: ${closestMesh.userData.id} at Y=${groundHeight.toFixed(2)} (${closestDistance.toFixed(1)} units away)`)
      }
    }
    
    return groundHeight
  }

  /**
   * Debug method to test collision detection at a specific position
   */
  public debugCollisionTest(position: THREE.Vector3): void {
    console.log(`=== 🔍 COLLISION DEBUG TEST at (${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)}) ===`)
    
    // Test ground height detection
    const groundHeight = this.getGroundHeightOptimized(position.x, position.z)
    console.log(`Ground height: ${groundHeight.toFixed(2)}`)
    
    // List all land meshes with their bounds
    console.log(`Land meshes (${this.landMeshes.length}):`)
    this.landMeshes.forEach((info, index) => {
      const bbox = info.boundingBox
      const contains = position.x >= bbox.min.x && position.x <= bbox.max.x && 
                      position.z >= bbox.min.z && position.z <= bbox.max.z
      console.log(`  ${index}: ${info.mesh.userData.id} bounds: X(${bbox.min.x.toFixed(1)} to ${bbox.max.x.toFixed(1)}) Z(${bbox.min.z.toFixed(1)} to ${bbox.max.z.toFixed(1)}) contains: ${contains}`)
    })
    
    console.log(`=== End Debug Test ===`)
  }

  /**
   * Simple debug method to check land mesh info
   */
  public debugLandMeshes(): void {
    console.log(`🏔️ LAND MESHES DEBUG (${this.landMeshes.length} registered):`)
    this.landMeshes.forEach((info, index) => {
      const mesh = info.mesh
      const bbox = info.boundingBox
      const size = bbox.getSize(new THREE.Vector3())
      console.log(`${index}: ${mesh.userData.id}`)
      console.log(`  Position: (${mesh.position.x}, ${mesh.position.y}, ${mesh.position.z})`)
      console.log(`  Size: ${size.x.toFixed(1)} x ${size.y.toFixed(1)} x ${size.z.toFixed(1)}`)
      console.log(`  Bounds: X(${bbox.min.x.toFixed(1)} to ${bbox.max.x.toFixed(1)}) Z(${bbox.min.z.toFixed(1)} to ${bbox.max.z.toFixed(1)})`)
      
      // Show shader parameters if available
      if (mesh.material instanceof THREE.ShaderMaterial && mesh.material.uniforms) {
        const uniforms = mesh.material.uniforms
        console.log(`  Shader Parameters:`)
        if (uniforms.uElevation) console.log(`    Elevation: ${uniforms.uElevation.value}`)
        if (uniforms.uRoughness) console.log(`    Roughness: ${uniforms.uRoughness.value}`)
        if (uniforms.uScale) console.log(`    Scale: ${uniforms.uScale.value}`)
        if (uniforms.uIslandRadius) console.log(`    Island Radius: ${uniforms.uIslandRadius.value}`)
        if (uniforms.uCoastSmoothness) console.log(`    Coast Smoothness: ${uniforms.uCoastSmoothness.value}`)
      }
    })
  }

  /**
   * Get terrain height using primitive bounding boxes
   */
  public getTerrainHeight(x: number, z: number): number {
    return this.getGroundHeightOptimized(x, z)
  }

  /**
   * Debug terrain height calculation at a specific point
   */
  public debugTerrainHeight(x: number, z: number): void {
    console.log(`🏔️ TERRAIN HEIGHT DEBUG at (${x.toFixed(2)}, ${z.toFixed(2)}):`)
    
    const groundHeight = this.getGroundHeightOptimized(x, z)
    console.log(`  Final Ground Height: ${groundHeight.toFixed(2)}`)
    
    // Test raycast directly
    const allMeshes = this.landMeshObjects
    this.tempVector.set(x, 500, z)
    this.tempVector2.set(0, -1, 0)
    this.raycaster.set(this.tempVector, this.tempVector2)
    const intersects = this.raycaster.intersectObjects(allMeshes, true)
    console.log(`  Raycast intersections: ${intersects.length}`)
    if (intersects.length > 0) {
      intersects.forEach((intersect, i) => {
        console.log(`    Intersection ${i}: Y=${intersect.point.y.toFixed(2)}, distance=${intersect.distance.toFixed(2)}, object=${intersect.object.userData.id || 'unnamed'}`)
        if (intersect.face) {
          const worldNormal = new THREE.Vector3()
          worldNormal.copy(intersect.face.normal)
          if (intersect.object instanceof THREE.Mesh) {
            intersect.object.getWorldQuaternion(this.tempQuaternion)
            worldNormal.applyQuaternion(this.tempQuaternion)
          }
          console.log(`      Normal: (${worldNormal.x.toFixed(2)}, ${worldNormal.y.toFixed(2)}, ${worldNormal.z.toFixed(2)})`)
        }
      })
    }
    
    // Show breakdown for each land mesh
    this.landMeshes.forEach((info, index) => {
      const mesh = info.mesh
      const boundingBox = info.boundingBox
      
      if (x >= boundingBox.min.x && x <= boundingBox.max.x &&
          z >= boundingBox.min.z && z <= boundingBox.max.z) {
        console.log(`  ${mesh.userData.id || 'unnamed'}: bbox min.y=${boundingBox.min.y.toFixed(2)}, max.y=${boundingBox.max.y.toFixed(2)}`)
        console.log(`    Mesh position: (${mesh.position.x.toFixed(2)}, ${mesh.position.y.toFixed(2)}, ${mesh.position.z.toFixed(2)})`)
        console.log(`    Mesh rotation: (${mesh.rotation.x.toFixed(2)}, ${mesh.rotation.y.toFixed(2)}, ${mesh.rotation.z.toFixed(2)})`)
        console.log(`    Mesh scale: (${mesh.scale.x.toFixed(2)}, ${mesh.scale.y.toFixed(2)}, ${mesh.scale.z.toFixed(2)})`)
      }
    })
  }

  /**
   * Quick test for terrain height
   */
  public testTerrainFix(): void {
    console.log(`🧪 TESTING TERRAIN HEIGHT:`)
    this.debugTerrainHeight(0, 0)
  }

  // ==========================================================================
  // DEBUG WIREFRAME VISUALIZATION
  // ==========================================================================

  private debugWireframeGroup: THREE.Group | null = null
  private debugScene: THREE.Scene | null = null

  /** Get registered heightmaps (for debug visualization). */
  public getHeightmaps(): HeightmapCollider[] {
    return this.heightmaps
  }

  /**
   * Toggle collision debug wireframes on/off.
   * Shows: land mesh bounding boxes (blue), heightmap grids (green),
   * registered collision volumes (yellow).
   */
  public toggleDebugWireframes(scene: THREE.Scene, visible?: boolean): boolean {
    this.debugScene = scene

    if (this.debugWireframeGroup) {
      const show = visible ?? !this.debugWireframeGroup.visible
      this.debugWireframeGroup.visible = show
      return show
    }

    // First call — build the wireframe group
    this.debugWireframeGroup = new THREE.Group()
    this.debugWireframeGroup.name = 'debug-collision-wireframes'

    // ── Land mesh bounding boxes (blue) ──
    for (const info of this.landMeshes) {
      const size = info.boundingBox.getSize(new THREE.Vector3())
      const center = info.boundingBox.getCenter(new THREE.Vector3())
      const geo = new THREE.BoxGeometry(size.x, size.y, size.z)
      const wire = new THREE.WireframeGeometry(geo)
      const line = new THREE.LineSegments(wire, new THREE.LineBasicMaterial({ color: 0x4488ff }))
      line.position.copy(center)
      this.debugWireframeGroup.add(line)
    }

    // ── Heightmap grid visualization (green points + red bounding box) ──
    for (const hm of this.heightmaps) {
      const pts: number[] = []
      for (let r = 0; r < hm.rows; r++) {
        for (let c = 0; c < hm.cols; c++) {
          const h = hm.heights[r * hm.cols + c]
          if (h <= -1e6) continue // skip invalid
          const x = hm.minX + (c / (hm.cols - 1)) * (hm.maxX - hm.minX)
          const z = hm.minZ + (r / (hm.rows - 1)) * (hm.maxZ - hm.minZ)
          pts.push(x, h, z)
        }
      }
      if (pts.length > 0) {
        const geo = new THREE.BufferGeometry()
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
        const points = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x00ff44, size: 0.4 }))
        this.debugWireframeGroup.add(points)
      }
      // Heightmap bounding box (red)
      const spanX = hm.maxX - hm.minX
      const spanZ = hm.maxZ - hm.minZ
      // Estimate Y span from valid heights
      let minY = Infinity, maxY = -Infinity
      for (let i = 0; i < hm.heights.length; i++) {
        const h = hm.heights[i]
        if (h <= -1e6) continue
        if (h < minY) minY = h
        if (h > maxY) maxY = h
      }
      if (minY < Infinity) {
        const spanY = maxY - minY || 1
        const boxGeo = new THREE.BoxGeometry(spanX, spanY, spanZ)
        const wire = new THREE.WireframeGeometry(boxGeo)
        const box = new THREE.LineSegments(wire, new THREE.LineBasicMaterial({ color: 0xff4444 }))
        box.position.set(
          hm.minX + spanX * 0.5,
          minY + spanY * 0.5,
          hm.minZ + spanZ * 0.5,
        )
        this.debugWireframeGroup.add(box)
      }
      console.log(`🗺️ Heightmap "${hm.id}": ${hm.cols}×${hm.rows} grid, bounds X[${hm.minX.toFixed(1)}..${hm.maxX.toFixed(1)}] Z[${hm.minZ.toFixed(1)}..${hm.maxZ.toFixed(1)}], Y range [${minY === Infinity ? 'empty' : minY.toFixed(1)}..${maxY === -Infinity ? 'empty' : maxY.toFixed(1)}]`)
    }

    // ── Registered collision volumes (yellow) ──
    for (const [, obj] of this.collidableObjects) {
      const wire = this.createDebugWireframe(obj.collisionVolume, 0xffff00)
      wire.position.copy(obj.collisionVolume.position)
      this.debugWireframeGroup.add(wire)
    }

    // ── Wall / obstacle colliders (orange = blocking, cyan = walkable) ──
    for (const wall of this.wallColliders) {
      const box = wall.box
      const size = box.getSize(new THREE.Vector3())
      const center = box.getCenter(new THREE.Vector3())
      const geo = new THREE.BoxGeometry(size.x, size.y, size.z)
      const wire = new THREE.WireframeGeometry(geo)
      const color = wall.walkable ? 0x00cccc : 0xff8800
      const line = new THREE.LineSegments(wire, new THREE.LineBasicMaterial({ color }))
      line.position.copy(center)
      this.debugWireframeGroup.add(line)
    }
    // ── Typed proxy colliders (coloured by kind) ──
    if (this.world) this.debugWireframeGroup.add(this.world.getDebugGroup())

    console.log(`🧱 Collision debug: ${this.world ? this.world.report() + ', ' : ''}${this.landMeshes.length} land, ${this.heightmaps.length} heightmaps, ${this.wallColliders.length} walls, ${this.collidableObjects.size} objects`)

    scene.add(this.debugWireframeGroup)
    return true
  }

  /**
   * Refresh wireframe positions (call if objects move at runtime).
   */
  public refreshDebugWireframes(): void {
    if (!this.debugWireframeGroup || !this.debugScene) return
    const wasVisible = this.debugWireframeGroup.visible
    this.debugScene.remove(this.debugWireframeGroup)
    this.debugWireframeGroup = null
    this.toggleDebugWireframes(this.debugScene, wasVisible)
  }
} 