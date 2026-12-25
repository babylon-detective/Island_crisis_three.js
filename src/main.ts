import './style.css'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import Stats from 'three/examples/jsm/libs/stats.module.js'
// GUI import removed — now handled by DebugGUIManager
import { Sky } from 'three/examples/jsm/objects/Sky.js'
import { ObjectManager } from './systems/ObjectManager'
import { ConfigManager } from './systems/ConfigManager'
import { ObjectLoader } from './systems/ObjectLoader'
import { AnimationSystem } from './systems/AnimationSystem'
import { ConsoleCommands } from './systems/ConsoleCommands'
import { CollisionSystem } from './systems/CollisionSystem'
import { CameraManager } from './systems/CameraManager'
import type { OcclusionActor } from './systems/CameraOcclusion'
import { PlayerController } from './systems/PlayerController'
import { ParameterManager } from './systems/ParameterManager'
import { ParameterGUI } from './systems/ParameterGUI'
import { ParameterIntegration } from './systems/ParameterIntegration'
import { logger, LogModule } from './systems/Logger'
import { traceInputCommand } from './systems/InputTrace'
import { performanceMonitor, adaptiveQuality, QualityTier, QualitySettings } from './systems/PerformanceMonitor'
import { DebugGUIManager } from './systems/DebugGUIManager'
import { HUDSystem, HUDData } from './systems/HUDSystem'
import { InputSystem, GamepadInputHandler } from './systems/InputSystem'
import type { GamepadPlayerInput } from './systems/InputSystem'
import { RetroPostProcessingSystem } from './systems/RetroPostProcessingSystem'
import { PauseManager } from './systems/PauseManager'
import { PauseOverlay } from './systems/PauseOverlay'
import { CharacterAnimationSystem, AnimationClipRegistry, buildQuaterniusToRigifyRemap } from './systems/CharacterAnimationSystem'
import { AnimationBrowser } from './systems/AnimationBrowser'
import { AnimationStateMachine, createPlayerStateMachineConfig, AnimStateParams } from './systems/AnimationStateMachine'
// SHOT_PARAMS/BattleShotType imports moved to DebugGUIManager
import { NPCSystem } from './systems/NPCSystem'
import { NPCAISystem } from './systems/NPCAISystem'
import { DistanceLODSystem, DistanceTier } from './systems/DistanceLODSystem'
import { DialogueManager } from './systems/DialogueSystem'
import { BattleSystem } from './systems/BattleSystem'
import { AbilityRuntime } from './systems/abilities/AbilityRuntime'
import { VFXSystem } from './systems/vfx/VFXSystem'
import { AbilityCastPresenter } from './systems/vfx/AbilityCastPresenter'
import { createAbilitiesMenuCard } from './systems/abilities/AbilityMenuCard'
import { createLoadoutMenuCard } from './systems/LoadoutMenuCard'
import { createMacroMenuCard } from './systems/party/MacroMenuCard'
import { BattleAnimSync, registerDefaultSyncPoints } from './systems/BattleAnimSync'
import { MenuSystem, type PlayerMenuStats } from './systems/MenuSystem'
import { ItemSystem } from './systems/ItemSystem'
import { GameFlags } from './systems/GameFlags'
import { LootTableRegistry } from './systems/LootTable'
import { SpawnSystem } from './systems/SpawnSystem'
import { ItemPickupSystem } from './systems/ItemPickupSystem'
import { PotionScatterSystem } from './systems/PotionScatterSystem'
import forestCommonLoot from './config/loot-tables/forest_common.json'
import forestHardLoot from './config/loot-tables/forest_hard.json'
import whisperingForestSpawns from './config/spawns/whispering_forest.json'
import { PlayerStatsSystem } from './systems/PlayerStatsSystem'
import { InventoryDisplay } from './systems/InventoryDisplay'
import { SoundSystem } from './systems/SoundSystem'
import { MoonCycle, type MoonPhase } from './systems/MoonCycle'
import { PartyRoster, ALLY_DEFS, ALLY_IDS, type AllyId, type AllyDefinition, type MemberId, memberColor } from './systems/party/PartyRoster'
import { LeaderSwap } from './systems/party/LeaderSwap'
import { createPartyMenuCard } from './systems/party/PartyMenuCard'
import { spinTurntable } from './systems/party/PartyTurntable'
import { SaveSystem } from './systems/save/SaveSystem'
import { SavePointSystem, KEEPER_NPC_ID, type SavePointConfig } from './systems/save/SavePointSystem'
import { openSlotPicker, isSlotPickerOpen } from './systems/save/SlotPicker'
import { anySaves, lastUsedSlot, listSlotMeta, formatPlaytime } from './systems/save/SaveSlots'
import type { InteractableSpec } from './systems/abilities/FieldInteractables'
import savePointConfig from './config/save-points.json'
import partyTrialsConfig from './config/party-trials.json'
import jumpSpotsConfig from './config/jump-spots.json'
import partySkitsConfig from './config/party-skits.json'
import { PartySkits, type SkitDef } from './systems/party/PartySkits'
import { JumpSpotSystem, type JumpSpotDef } from './systems/JumpSpotSystem'
import { installCameraRigDebug } from './systems/camera/CameraRigDebug'
import { MoonPhaseHUD } from './systems/MoonPhaseHUD'
import { ClimbSystem } from './systems/ClimbSystem'
import { WaterSystem } from './systems/WaterSystem'
import { TreeSwaySystem } from './systems/TreeSwaySystem'
import { FootIKSystem } from './systems/FootIKSystem'
import { GodRaySystem } from './systems/GodRaySystem'
import { LocalLightSystem } from './systems/LocalLightSystem'
import { EnvironmentActables } from './systems/abilities/EnvironmentActables'
import { FieldTargetMode } from './systems/abilities/FieldTargetMode'
import { sceneLightUniforms, SCENE_LIGHT_UNIFORMS, CHAR_SUN_UNIFORMS, installAerialFogChunk } from './systems/SceneLighting'
import { SHADERS, ShaderPath, LIGHTING_VERTEX_CHUNK, LIGHTING_FRAGMENT_CHUNK } from './shaderImports'

// TSL (Three Shader Language) - works with both WebGL and WebGPU!
// import { 
//   sin, 
//   cos, 
//   mul, 
//   add, 
//   mix, 
//   vec3, 
//   vec4, 
//   positionGeometry, 
//   uniform,
//   time
// } from 'three/tsl'

// ============================================================================
// SHADER LOADING UTILITIES
// ============================================================================

interface ShaderConfig {
  vertexPath: string
  fragmentPath: string
}

class ShaderLoader {
  private static cache: Map<string, string> = new Map()

  public static async loadShader(path: string): Promise<string> {
    if (this.cache.has(path)) {
      return this.cache.get(path)!
    }

    try {
      // Use imported shaders instead of fetch for production compatibility
      if (path in SHADERS) {
        const content = SHADERS[path as ShaderPath]
        this.cache.set(path, content)
        return content
      }
      
      // Fallback to fetch for development/custom shaders
      const response = await fetch(path)
      if (!response.ok) {
        throw new Error(`Failed to load shader: ${path}`)
      }
      const content = await response.text()
      this.cache.set(path, content)
      return content
    } catch (error) {
      logger.error(LogModule.SYSTEM, `Error loading shader ${path}:`, error)
      throw error
    }
  }

  public static async loadShaderPair(config: ShaderConfig): Promise<{ vertex: string; fragment: string }> {
    const [vertex, fragment] = await Promise.all([
      this.loadShader(config.vertexPath),
      this.loadShader(config.fragmentPath)
    ])
    return { vertex, fragment }
  }
}

// ============================================================================
// OCEAN LOD SYSTEM
// ============================================================================

interface OceanLODLevel {
  geometry: THREE.PlaneGeometry
  material: THREE.ShaderMaterial | THREE.MeshStandardMaterial
  mesh: THREE.Mesh
  shadowMesh: THREE.Mesh
  distance: number
  size: number
  segments: number
}

interface LandPiece {
  geometry: THREE.BufferGeometry
  material: THREE.ShaderMaterial | THREE.MeshStandardMaterial
  mesh: THREE.Mesh
  shadowMesh: THREE.Mesh
  id: string
  type: 'plane' | 'box' | 'sphere' | 'cylinder' | 'custom'
  scale: number
}

/** Still-water height of the open ocean (meshes, water volume and collision floor). */
const OCEAN_LEVEL = -2

class OceanLODSystem {
  private lodLevels: OceanLODLevel[] = []
  private camera: THREE.Camera
  private scene: THREE.Scene
  private oceanUniforms: { [key: string]: { value: any } }
  private visible = true

  constructor(camera: THREE.Camera, scene: THREE.Scene) {
    this.camera = camera
    this.scene = scene
    this.oceanUniforms = {
      // three.js light/shadow uniforms: the water receives sun shadows
      ...THREE.UniformsLib.lights,
      uTime: { value: 0 },
      uAmplitude: { value: 0.5 },
      uWindDirection: { value: new THREE.Vector2(1, 0.5) },
      uWindStrength: { value: 1.0 },
      uWaveLength: { value: 2.0 },
      uWaveSpeed: { value: 1.0 },
      uWaterColor: { value: new THREE.Color(0x006994) },
      uDeepWaterColor: { value: new THREE.Color(0x003366) },
      uFoamColor: { value: new THREE.Color(0xffffff) },
      uTransparency: { value: 0.8 },
      uReflectionStrength: { value: 0.6 },
      uSunDirection: { value: new THREE.Vector3(0.5, 0.8, 0.2) },
      uSunColor: { value: new THREE.Color(0xffffff) },
      uSunIntensity: { value: 1.0 }
    }
  }

  public async createLODLevels(oceanShaders: { vertex: string; fragment: string }): Promise<void> {
    // Simplified LOD system with only 3 levels for smoother transitions
    const lodConfigs = [
      { distance: 0, size: 300, segments: 128 },    // Close - high detail
      { distance: 200, size: 800, segments: 64 },   // Medium - medium detail  
      { distance: 800, size: 2000, segments: 32 }   // Far - low detail (large coverage)
    ]

    for (let i = 0; i < lodConfigs.length; i++) {
      const config = lodConfigs[i]
      
      // Create geometry with appropriate detail level  
      const geometry = new THREE.PlaneGeometry(config.size, config.size, config.segments, config.segments)
      geometry.rotateX(-Math.PI / 2) // Rotate to make it horizontal (X-Z plane)

      // Add random attributes for wave variation
      const positionAttribute = geometry.getAttribute('position')
      const randomValues = new Float32Array(positionAttribute.count)
      for (let j = 0; j < randomValues.length; j++) {
        randomValues[j] = Math.random()
      }
      geometry.setAttribute('aRandom', new THREE.BufferAttribute(randomValues, 1))

      // Create material with shared uniforms
      let material: THREE.ShaderMaterial | THREE.MeshStandardMaterial
      try {
        const shaderMaterial = new THREE.ShaderMaterial({
          vertexShader: oceanShaders.vertex,
          fragmentShader: oceanShaders.fragment,
          uniforms: this.oceanUniforms,
          lights: true,
          transparent: true,
          side: THREE.DoubleSide,
          blending: THREE.NormalBlending,
          depthWrite: true, // Enable depth writing for proper sorting
          depthTest: true,
          alphaTest: 0.1 // Discard fully transparent pixels
        })
        material = shaderMaterial
        console.log(`✅ Ocean LOD ${i} shader compiled successfully`)
      } catch (error) {
        console.warn(`⚠️ Ocean LOD ${i} shader compilation failed, using fallback:`, error)
        // Fallback to standard material for mobile
        material = new THREE.MeshStandardMaterial({
          color: 0x006994,
          transparent: true,
          opacity: 0.8,
          roughness: 0.1,
          metalness: 0.8,
          side: THREE.DoubleSide
        })
      }

      // Create mesh
      const mesh = new THREE.Mesh(geometry, material)
      mesh.position.set(0, OCEAN_LEVEL, 0) // Fixed position at origin
      mesh.userData = { 
        id: `ocean-lod-${i}`, 
        type: 'ocean', 
        lodLevel: i,
        distance: config.distance,
        size: config.size 
      }

      // Ocean receives shadows but cannot cast them with custom shaders
      mesh.receiveShadow = true  // Water receives shadows from land
      mesh.castShadow = false    // Custom shaders don't support shadow casting
      
      // Create invisible shadow-casting plane for this LOD level
      const shadowGeometry = new THREE.PlaneGeometry(config.size, config.size, 32, 32)
      shadowGeometry.rotateX(-Math.PI / 2)
      
      const shadowMaterial = new THREE.MeshStandardMaterial({
        transparent: true,
        opacity: 0, // Invisible
        color: 0x006994,
        depthWrite: false // Don't write to depth buffer to avoid interfering with ocean
      })
      
      const shadowMesh = new THREE.Mesh(shadowGeometry, shadowMaterial)
      shadowMesh.position.set(0, -1.9, 0) // Slightly higher than ocean to avoid Z-fighting
      shadowMesh.castShadow = true
      shadowMesh.receiveShadow = false
      shadowMesh.userData = { 
        id: `ocean-shadow-${i}`, 
        type: 'ocean-shadow', 
        lodLevel: i,
        visible: false // Mark as helper mesh
      }
      
      this.scene.add(shadowMesh)

      // Add to scene
      this.scene.add(mesh)

      // Store LOD level
      this.lodLevels.push({
        geometry,
        material,
        mesh,
        shadowMesh,
        distance: config.distance,
        size: config.size,
        segments: config.segments
      })
    }

    console.log(`🌊 Simplified Ocean LOD System created with ${this.lodLevels.length} levels`)
    console.log('🌊 Ocean shadow settings: receiveShadow=true, invisible shadow casters added')
  }

  public update(time: number): void {
    // Update time uniform for all levels
    this.oceanUniforms.uTime.value = time * 0.001

    const cameraPosition = this.camera.position
    
    // Calculate camera distance from origin for zoom-based decisions
    const cameraDistance = Math.sqrt(
      cameraPosition.x * cameraPosition.x + 
      cameraPosition.z * cameraPosition.z
    )
    
    // Determine which single LOD level to show based on camera distance
    let activeLODIndex = 0
    
    if (cameraDistance < 150) {
      activeLODIndex = 0 // Close: high detail
    } else if (cameraDistance < 600) {
      activeLODIndex = 1 // Medium: medium detail
    } else {
      activeLODIndex = 2 // Far: low detail
    }
    
    for (let i = 0; i < this.lodLevels.length; i++) {
      const level = this.lodLevels[i]
      
      // Only the active LOD level is visible - eliminates jumping between levels
      const isActive = this.visible && (i === activeLODIndex)
      level.mesh.visible = isActive
      level.shadowMesh.visible = isActive
      
      if (isActive) {
        // Keep ocean centered at global origin - DO NOT follow camera
        level.mesh.position.set(0, OCEAN_LEVEL, 0)
        level.shadowMesh.position.set(0, -1.9, 0)
        
        // For close-up detail, allow slight following to prevent edge visibility
        if (i === 0 && cameraDistance < 100) {
          // Only follow camera when very close to prevent seeing edges
          const followX = Math.max(-50, Math.min(50, cameraPosition.x * 0.3))
          const followZ = Math.max(-50, Math.min(50, cameraPosition.z * 0.3))
          level.mesh.position.x = followX
          level.mesh.position.z = followZ
          level.shadowMesh.position.set(followX, -1.9, followZ)
        }
      }
    }
  }

  /** Hide every ocean LOD, including its shadow proxy, for modal scenes. */
  public setVisible(visible: boolean): void {
    this.visible = visible
    if (!visible) {
      for (const level of this.lodLevels) {
        level.mesh.visible = false
        level.shadowMesh.visible = false
      }
    }
  }

  public setWaveAmplitude(amplitude: number): void {
    this.oceanUniforms.uAmplitude.value = amplitude
  }

  /**
   * CPU mirror of the deterministic sine layers in ocean-vertex.glsl (the
   * simplex-noise layers are omitted). Keep in sync with the shader.
   */
  public getWaveOffset(x: number, z: number): number {
    const t = this.oceanUniforms.uTime.value * this.oceanUniforms.uWaveSpeed.value
    const a = this.oceanUniforms.uAmplitude.value
    return (
      Math.sin(x * 0.02 + z * 0.01 + t * 0.5) * a * 2.0 +
      Math.sin(x * 0.03 + z * 0.02 + t * 0.3) * a * 1.5 +
      Math.sin(x * 0.1 + z * 0.05 + t * 1.2) * a * 0.8 +
      Math.sin(x * 0.15 + z * 0.08 + t * 0.9) * a * 0.6 +
      Math.sin(x * 0.4 + z * 0.3 + t * 2.0) * a * 0.3 +
      Math.sin(x * 0.6 + z * 0.4 + t * 1.8) * a * 0.2
    )
  }

  public setWindDirection(x: number, z: number): void {
    this.oceanUniforms.uWindDirection.value.set(x, z)
  }

  public setWindStrength(strength: number): void {
    this.oceanUniforms.uWindStrength.value = strength
  }

  /** Shared wind direction (x, z) uniform — trees sway along the same wind. */
  public getWindDirectionUniform(): { value: THREE.Vector2 } {
    return this.oceanUniforms.uWindDirection
  }

  public setWaterColors(shallow: THREE.Color, deep: THREE.Color): void {
    this.oceanUniforms.uWaterColor.value.copy(shallow)
    this.oceanUniforms.uDeepWaterColor.value.copy(deep)
  }

  public setSunDirection(direction: THREE.Vector3): void {
    this.oceanUniforms.uSunDirection.value.copy(direction)
  }

  public setSunColor(color: THREE.Color): void {
    this.oceanUniforms.uSunColor.value.copy(color)
  }

  public setSunIntensity(intensity: number): void {
    this.oceanUniforms.uSunIntensity.value = intensity
  }

  public getLODLevels(): OceanLODLevel[] {
    return this.lodLevels
  }

  // Legacy method removed - position locking now handled by ObjectManager

  public resetOceanPositions(): void {
    // Reset all ocean planes to origin
    for (let i = 0; i < this.lodLevels.length; i++) {
      const level = this.lodLevels[i]
      level.mesh.position.set(0, OCEAN_LEVEL, 0) // Reset to origin
      level.shadowMesh.position.set(0, -1.9, 0) // Reset shadow mesh too
    }
  }

  public setOceanShadowCasting(enabled: boolean): void {
    for (let i = 0; i < this.lodLevels.length; i++) {
      this.lodLevels[i].shadowMesh.castShadow = enabled
    }
    console.log(`🌊 Ocean shadow casting: ${enabled ? 'enabled' : 'disabled'}`)
  }

  public setOceanShadowReceiving(enabled: boolean): void {
    for (let i = 0; i < this.lodLevels.length; i++) {
      this.lodLevels[i].mesh.receiveShadow = enabled
    }
    console.log(`🌊 Ocean shadow receiving: ${enabled ? 'enabled' : 'disabled'}`)
  }

  /** Rebuild the close-range ocean LOD geometry with a different segment count */
  public setCloseSegments(segments: number): void {
    const level = this.lodLevels[0]
    if (!level || level.segments === segments) return

    const oldGeometry = level.geometry
    const newGeometry = new THREE.PlaneGeometry(level.size, level.size, segments, segments)
    newGeometry.rotateX(-Math.PI / 2)

    // Recreate random attribute for wave variation
    const posCount = newGeometry.getAttribute('position').count
    const randomValues = new Float32Array(posCount)
    for (let j = 0; j < posCount; j++) randomValues[j] = Math.random()
    newGeometry.setAttribute('aRandom', new THREE.BufferAttribute(randomValues, 1))

    level.mesh.geometry = newGeometry
    level.geometry = newGeometry
    level.segments = segments
    oldGeometry.dispose()
  }
}

class LandSystem {
  private landPieces: LandPiece[] = []
  private scene: THREE.Scene
  private landUniforms: { [key: string]: { value: any } }
  private collisionSystem?: CollisionSystem

  constructor(scene: THREE.Scene) {
    this.scene = scene
    this.landUniforms = {
      // Three.js light/shadow uniforms — needed for USE_SHADOWMAP in the land shader
      ...THREE.UniformsLib.lights,
      uTime: { value: 0 },
      uElevation: { value: 8.0 }, // Increased for more dramatic peaks
      uRoughness: { value: 1.2 }, // More terrain variation
      uScale: { value: 0.8 }, // Tighter terrain features
      uLandColor: { value: new THREE.Color(0x4a7c59) }, // Forest green
      uRockColor: { value: new THREE.Color(0x8b7355) }, // Rock brown
      uSandColor: { value: new THREE.Color(0xc2b280) }, // Sandy beige
      uMoisture: { value: 0.3 }, // Drier for more rocky appearance
      uSunDirection: { value: new THREE.Vector3(0.5, 0.8, 0.2) },
      uSunColor: { value: new THREE.Color(1, 1, 0.9) },
      uSunIntensity: { value: 1.0 },
      uIslandRadius: { value: 35.0 }, // Smaller for steeper dropoff
      uCoastSmoothness: { value: 8.0 }, // Sharper coastline
      uSeaLevel: { value: -4.0 }, // Deeper edges
      // Spotlight uniforms, 
      uSpotlightPosition: { value: new THREE.Vector3(0, 30, 0) },
      uSpotlightDirection: { value: new THREE.Vector3(0, -1, 0) },
      uSpotlightColor: { value: new THREE.Color(1, 1, 1) },
      uSpotlightIntensity: { value: 0.0 },
      uSpotlightAngle: { value: 1 * (Math.PI / 180) }, // 1 degree
      uSpotlightPenumbra: { value: 0.15 },
      uSpotlightDistance: { value: 173 }
    }
  }

  public async createLandPiece(
    type: 'plane' | 'box' | 'sphere' | 'cylinder' | 'custom',
    landShaders: { vertex: string; fragment: string },
    options: {
      id?: string
      position?: THREE.Vector3
      rotation?: THREE.Euler
      scale?: THREE.Vector3
      size?: number
      segments?: number
      customGeometry?: THREE.BufferGeometry
    } = {}
  ): Promise<LandPiece> {
    const {
      id = `land-${type}-${Date.now()}`,
      position = new THREE.Vector3(0, 0, 0),
      rotation = new THREE.Euler(0, 0, 0),
      scale = new THREE.Vector3(1, 1, 1),
      size = 50,
      segments = 64,
      customGeometry
    } = options

    // Create geometry based on type
    let geometry: THREE.BufferGeometry

    switch (type) {
      case 'plane':
        geometry = new THREE.PlaneGeometry(size, size, segments, segments)
        geometry.rotateX(-Math.PI / 2) // Make horizontal
        break
      case 'box':
        geometry = new THREE.BoxGeometry(size, size * 0.5, size, segments, segments, segments)
        break
      case 'sphere':
        geometry = new THREE.SphereGeometry(size * 0.5, segments, segments)
        break
      case 'cylinder':
        geometry = new THREE.CylinderGeometry(size * 0.5, size * 0.5, size * 0.3, segments, segments)
        break
      case 'custom':
        if (!customGeometry) {
          throw new Error('Custom geometry required for custom type')
        }
        geometry = customGeometry
        break
      default:
        throw new Error(`Unknown land type: ${type}`)
    }

    // Create material with land shader
    let material: THREE.ShaderMaterial | THREE.MeshStandardMaterial
    try {
      const shaderMaterial = new THREE.ShaderMaterial({
        vertexShader: landShaders.vertex,
        fragmentShader: landShaders.fragment,
        uniforms: this.landUniforms,
        side: THREE.DoubleSide,
        wireframe: false,
        lights: true  // Enables USE_SHADOWMAP defines so land receives shadows
      })
      
      // Test compilation by forcing a render check
      material = shaderMaterial
      console.log('✅ Land shader compiled successfully')
    } catch (error) {
      console.warn('⚠️ Land shader compilation failed, using fallback material:', error)
      // Fallback to standard material for mobile compatibility
      material = new THREE.MeshStandardMaterial({
        color: 0x3a6b35,
        roughness: 0.8,
        metalness: 0.2,
        side: THREE.DoubleSide
      })
    }

    // Create mesh
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.copy(position)
    mesh.rotation.copy(rotation)
    mesh.scale.copy(scale)
    mesh.userData = {
      id,
      type: 'land',
      landType: type,
      scale: scale.x
    }

    // Land can receive shadows but cannot cast them with custom shaders
    mesh.castShadow = false    // Custom shaders don't support shadow casting
    mesh.receiveShadow = true  // Land receives shadows from other objects
    
    // Create invisible shadow-casting geometry for proper shadows
    const shadowGeometry = geometry.clone()
    const shadowMaterial = new THREE.MeshStandardMaterial({
      transparent: true,
      opacity: 0, // Invisible
      color: 0x8B4513,
      depthWrite: false // Don't write to depth buffer to avoid interfering with ocean
    })
    
    const shadowMesh = new THREE.Mesh(shadowGeometry, shadowMaterial)
    shadowMesh.position.copy(position)
    shadowMesh.rotation.copy(rotation)
    shadowMesh.scale.copy(scale)
    shadowMesh.castShadow = true
    shadowMesh.receiveShadow = false
    shadowMesh.userData = { 
      id: `${id}-shadow`, 
      type: 'land-shadow',
      visible: false // Mark as helper mesh
    }
    
    this.scene.add(shadowMesh)

    // Add to scene
    this.scene.add(mesh)

    // Create land piece object
    const landPiece: LandPiece = {
      geometry,
      material,
      mesh,
      shadowMesh,
      id,
      type,
      scale: scale.x
    }

    // Store land piece
    this.landPieces.push(landPiece)

    // Note: Land meshes are now registered centrally in createContent() method
    // This ensures proper initialization order and avoids duplicate registration

    console.log(`🏔️ Land piece created: ${type} (${id}) - receiveShadow=true, invisible shadow caster added`)
    return landPiece
  }

  public update(time: number): void {
    // Update time uniform for all land pieces
    this.landUniforms.uTime.value = time * 0.001
  }

  /**
   * Set collision system reference for automatic updates
   */
  public setCollisionSystem(collisionSystem: CollisionSystem): void {
    this.collisionSystem = collisionSystem
  }

  public setElevation(elevation: number): void {
    this.landUniforms.uElevation.value = elevation
    // TODO: Update collision geometry when parameters change
    console.log(`🏔️ Elevation set to ${elevation} - use refreshCollisionMeshes() to update collision`)
  }

  public setRoughness(roughness: number): void {
    this.landUniforms.uRoughness.value = roughness
    // TODO: Update collision geometry when parameters change  
    console.log(`🏔️ Roughness set to ${roughness} - use refreshCollisionMeshes() to update collision`)
  }

  public setScale(scale: number): void {
    this.landUniforms.uScale.value = scale
    // TODO: Update collision geometry when parameters change
    console.log(`🏔️ Scale set to ${scale} - use refreshCollisionMeshes() to update collision`)
  }

  public setLandColor(color: THREE.Color): void {
    this.landUniforms.uLandColor.value.copy(color)
  }

  public setRockColor(color: THREE.Color): void {
    this.landUniforms.uRockColor.value.copy(color)
  }

  public setSandColor(color: THREE.Color): void {
    this.landUniforms.uSandColor.value.copy(color)
  }

  public setMoisture(moisture: number): void {
    this.landUniforms.uMoisture.value = moisture
  }

  public setSunDirection(direction: THREE.Vector3): void {
    this.landUniforms.uSunDirection.value.copy(direction)
  }

  public setSunColor(color: THREE.Color): void {
    this.landUniforms.uSunColor.value.copy(color)
  }

  public setSunIntensity(intensity: number): void {
    this.landUniforms.uSunIntensity.value = intensity
  }

  public setSpotlightPosition(position: THREE.Vector3): void {
    this.landUniforms.uSpotlightPosition.value.copy(position)
  }

  public setSpotlightDirection(direction: THREE.Vector3): void {
    this.landUniforms.uSpotlightDirection.value.copy(direction)
  }

  public setSpotlightColor(color: THREE.Color): void {
    this.landUniforms.uSpotlightColor.value.copy(color)
  }

  public setSpotlightIntensity(intensity: number): void {
    this.landUniforms.uSpotlightIntensity.value = intensity
  }

  public setSpotlightAngle(angle: number): void {
    this.landUniforms.uSpotlightAngle.value = angle
  }

  public setSpotlightPenumbra(penumbra: number): void {
    this.landUniforms.uSpotlightPenumbra.value = penumbra
  }

  public setSpotlightDistance(distance: number): void {
    this.landUniforms.uSpotlightDistance.value = distance
  }

  public setIslandRadius(radius: number): void {
    this.landUniforms.uIslandRadius.value = radius
  }

  public setCoastSmoothness(smoothness: number): void {
    this.landUniforms.uCoastSmoothness.value = smoothness
  }

  public setSeaLevel(level: number): void {
    this.landUniforms.uSeaLevel.value = level
  }

  public getLandUniforms(): { [key: string]: { value: any } } {
    return this.landUniforms
  }

  public removeLandPiece(id: string): boolean {
    const index = this.landPieces.findIndex(piece => piece.id === id)
    if (index !== -1) {
      const piece = this.landPieces[index]
      this.scene.remove(piece.mesh)
      this.scene.remove(piece.shadowMesh)
      piece.geometry.dispose()
      piece.material.dispose()
      if (Array.isArray(piece.shadowMesh.material)) {
        piece.shadowMesh.material.forEach(mat => mat.dispose())
      } else {
        piece.shadowMesh.material.dispose()
      }
      piece.shadowMesh.geometry.dispose()
      this.landPieces.splice(index, 1)
      console.log(`🏔️ Land piece removed: ${id}`)
      return true
    }
    return false
  }

  public getLandPieces(): LandPiece[] {
    return this.landPieces
  }

  public getLandPiece(id: string): LandPiece | undefined {
    return this.landPieces.find(piece => piece.id === id)
  }

  public clearAllLand(): void {
    this.landPieces.forEach(piece => {
      this.scene.remove(piece.mesh)
      this.scene.remove(piece.shadowMesh)
      piece.geometry.dispose()
      piece.material.dispose()
      if (Array.isArray(piece.shadowMesh.material)) {
        piece.shadowMesh.material.forEach(mat => mat.dispose())
      } else {
        piece.shadowMesh.material.dispose()
      }
      piece.shadowMesh.geometry.dispose()
    })
    this.landPieces = []
    console.log('🏔️ All land pieces cleared')
    
    // Clear collision system land meshes when all land is cleared
    if (this.collisionSystem) {
      this.collisionSystem.registerLandMeshes([])
    }
  }

  public setLandShadowCasting(enabled: boolean): void {
    this.landPieces.forEach(piece => {
      piece.shadowMesh.castShadow = enabled
    })
    console.log(`🏔️ Land shadow casting: ${enabled ? 'enabled' : 'disabled'}`)
  }

  public setLandShadowReceiving(enabled: boolean): void {
    this.landPieces.forEach(piece => {
      piece.mesh.receiveShadow = enabled
    })
    console.log(`🏔️ Land shadow receiving: ${enabled ? 'enabled' : 'disabled'}`)
  }

  // ============================================================================
  // LAND MESH ACCESS (FOR PRIMITIVE COLLISION)
  // ============================================================================

  /**
   * Get all land meshes (for primitive collision registration)
   * Note: Using imported model geometry directly - no dynamic collision generation
   */
  public getLandMeshes(): THREE.Mesh[] {
    return this.landPieces.map(piece => piece.mesh)
  }
}

// ============================================================================
// TYPESCRIPT INTERFACES & TYPES
// ============================================================================

interface CameraConfig {
  fov: number
  aspect: number
  near: number
  far: number
  position: THREE.Vector3
}

interface RendererConfig {
  antialias: boolean
  shadows: boolean
}

interface SceneConfig {
  backgroundColor: THREE.Color
  fog?: THREE.Fog
}

interface SkyConfig {
  turbidity: number
  rayleigh: number
  mieCoefficient: number
  mieDirectionalG: number
  elevation: number
  azimuth: number
  exposure: number
}

enum DeviceType {
  MOBILE = 'mobile',
  TABLET = 'tablet',
  DESKTOP = 'desktop'
}

type InputMethod = 'touch' | 'mouse' | 'keyboard'
type ActiveInputMode = InputMethod | 'gamepad'
type QualityPreset = 'ultra' | 'high' | 'medium' | 'low' | 'potato'

interface AnimationConfig {
  duration: number
  easing: (t: number) => number
  loop: boolean
  yoyo: boolean
  delay: number
  onStart?: () => void
  onUpdate?: (progress: number) => void
  onComplete?: () => void
}

interface DebugState {
  active: boolean
  stats: Stats | null
  debugGUIManager: DebugGUIManager | null
  helpers: THREE.Object3D[]
  freezeSun: boolean
}

// ============================================================================
// EASING FUNCTIONS
// ============================================================================

const Easing = {
  linear: (t: number): number => t,
  easeInQuad: (t: number): number => t * t,
  easeOutQuad: (t: number): number => t * (2 - t),
  easeInOutQuad: (t: number): number => t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t,
  easeInCubic: (t: number): number => t * t * t,
  easeOutCubic: (t: number): number => (--t) * t * t + 1,
  easeInOutCubic: (t: number): number => t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1,
  easeOutElastic: (t: number): number => {
    if (t === 0) return 0
    if (t === 1) return 1
    const p = 0.3
    const s = p / 4
    return Math.pow(2, -10 * t) * Math.sin((t - s) * (2 * Math.PI) / p) + 1
  },
  easeInOutSine: (t: number): number => {
    if (t < 0.5) {
      return 0.5 * Math.sin(t * Math.PI)
    } else {
      return 0.5 * Math.sin((t - 1) * Math.PI) + 1
    }
  }
} as const

// ============================================================================
// PLAYER DEFAULTS — single source of truth for player speed/physics
// Change values here; they propagate to PlayerController, ParameterManager, & GUI.
// ============================================================================
/** Follower FSM states (createNPCStateMachineConfig) where foot IK applies. */
const FOLLOWER_IK_STATES = new Set(['idle', 'walk', 'run'])

/**
 * New-game spawn: Islamic tower ground floor, ~2 m in front of the spiral stair's
 * first tread (tower centre ≈ (-44.45, -8.58); stair starts on the +x side and
 * climbs toward −z). yaw π faces −z; camera yaw 0 sits behind the player.
 */
const NEW_GAME_SPAWN = { x: -40.95, z: -6.6, yaw: Math.PI, cameraYaw: 0, probeFromY: 1.0 }

const PLAYER_DEFAULTS = {
  height: 1.8,
  radius: 0.5,
  mass: 70,
  walkSpeed: 1.4,   // m/s — matches UAL walk animation
  runSpeed: 5.0,    // m/s — matches UAL run (Jog_Fwd) animation
  sprintSpeed: 8.5, // m/s — matches UAL Sprint_Loop animation
  jumpForce: 15.0,
  gravity: 8.0,
  groundCheckDistance: 0.1,
  maxStepHeight: 0.45, // stairs are 0.19 m; anything taller is a wall or a climb
  friction: 0.8,
  airResistance: 0.95,
} as const

// ============================================================================
// ANIMATION SYSTEM
// Animation classes moved to separate AnimationSystem module
// ============================================================================

// ============================================================================
// MAIN APPLICATION CLASS
// ============================================================================

class IntegratedThreeJSApp {
  private scene!: THREE.Scene
  private camera!: THREE.PerspectiveCamera
  private renderer!: THREE.WebGLRenderer
  private controls!: OrbitControls
  
  // Animation and systems
  private animationSystem: AnimationSystem
  private oceanLODSystem: OceanLODSystem | null = null
  private waterSystem = new WaterSystem()
  private landSystem: LandSystem | null = null
  private deviceType: DeviceType
  private inputMethods: InputMethod[]
  private activeInputMode: ActiveInputMode
  
  // Unified management systems
  private objectManager!: ObjectManager
  private configManager: ConfigManager
  private consoleCommands!: ConsoleCommands
  
  // New modular systems
  private collisionSystem!: CollisionSystem
  private cameraManager!: CameraManager
  private playerController!: PlayerController
  private parameterManager!: ParameterManager
  private parameterGUI!: ParameterGUI
  private parameterIntegration!: ParameterIntegration
  private hudSystem!: HUDSystem
  private inputSystem!: InputSystem
  private gamepadHandler!: GamepadInputHandler
  private gamepadHoldLatch = { confirm: false, fight: false }
  private retroPostProcessing!: RetroPostProcessingSystem
  
  // Character animation system (skeletal / GLB clip-based)
  private characterAnimationSystem: CharacterAnimationSystem = new CharacterAnimationSystem()
  private playerAnimStateMachine: AnimationStateMachine | null = null
  private animationBrowser: AnimationBrowser | null = null

  // NPC systems
  private npcSystem: NPCSystem | null = null
  private npcAISystem: NPCAISystem | null = null
  private distanceLOD: DistanceLODSystem = new DistanceLODSystem()
  private treeSway: TreeSwaySystem | null = null
  /** Post-mixer foot placement on slopes / stairs (docs/FOOT_IK.md). */
  private footIK: FootIKSystem | null = null
  private dialogueManager: DialogueManager | null = null
  private battleSystem: BattleSystem | null = null
  /** Ability system composition root (combat / field / shared). See docs/ABILITY_SYSTEM.md. */
  private abilityRuntime: AbilityRuntime | null = null
  private battleAnimSync: BattleAnimSync | null = null
  /** GLSL ability VFX + the cast choreography shared by battle and field. */
  private vfxSystem: VFXSystem | null = null
  private castPresenter: AbilityCastPresenter | null = null
  private menuSystem: MenuSystem | null = null
  private itemSystem: ItemSystem = new ItemSystem()
  /** Story/quest flags + player level — gates spawn-point conditions. */
  private gameFlags: GameFlags = new GameFlags()
  /** Reusable weighted loot tables, referenced by spawn points (never hardcode an item into a location). */
  private lootTables: LootTableRegistry = new LootTableRegistry()
  private spawnSystem: SpawnSystem | null = null
  private itemPickupSystem: ItemPickupSystem | null = null
  private jumpSpots: JumpSpotSystem | null = null
  private partySkits: PartySkits | null = null
  private potionScatterSystem: PotionScatterSystem | null = null
  /** Single source of truth for player HP; shared by BattleSystem and InventoryDisplay so it persists across battles and exploration. */
  private playerStats: PlayerStatsSystem = new PlayerStatsSystem(30)
  private inventoryDisplay: InventoryDisplay | null = null
  private soundSystem: SoundSystem = new SoundSystem()
  /** Moon phase (48 footsteps each) → battle theme + top-center icon. */
  private moonCycle: MoonCycle = new MoonCycle()
  private moonHUD: MoonPhaseHUD | null = null
  /** Recruitable allies (Ember / Vesper / Sol) — see docs/PARTY_AND_TURNS.md. */
  private partyRoster: PartyRoster = new PartyRoster()
  /** Field leader body swap + unique field kits (O / U, RB / LB, ⇄ chip). */
  private leaderSwap: LeaderSwap | null = null
  /** Classic save points: 5 slots, recorded at the white Keeper (docs/SAVE_SYSTEM.md). */
  private saveSystem: SaveSystem = new SaveSystem()
  private savePoints: SavePointSystem | null = null
  private playtimeSec = 0
  /** Resolves once NPCs, battle, items, abilities and the Keeper exist (boot applies the save after it). */
  private npcReady: Promise<void> = Promise.resolve()
  private climbSystem: ClimbSystem | null = null

  // Pause system
  private pauseManager: PauseManager = new PauseManager()
  private pauseOverlay: PauseOverlay = new PauseOverlay()
  private lastPauseToggleTime: number = 0
  private pauseToggleCooldownMs: number = 250
  private gameplayInputEnabled: boolean = false
  private mobileButtons: {
    confirm: HTMLButtonElement | null
    attack: HTMLButtonElement | null
    escape: HTMLButtonElement | null
    start: HTMLButtonElement | null
    menu: HTMLButtonElement | null
    quick: HTMLButtonElement | null
  } = {
    confirm: null,
    attack: null,
    escape: null,
    start: null,  // IC pause button (upper-left)
    menu: null,   // Menu Event button (upper-right)
    quick: null,  // ⚡ Quick Menu button (upper-right, below menu)
  }
  
  // Lighting references for dynamic control
  private ambientLight!: THREE.AmbientLight
  private keyLight!: THREE.DirectionalLight
  private fillLight!: THREE.DirectionalLight
  /** Sky / ground ambient for built-in materials (custom shaders use SCENE_LIGHT_UNIFORMS). */
  private hemiLight!: THREE.HemisphereLight
  /**
   * Lighting tunables (docs/LIGHTING.md). standardLightScale converts the
   * shader-scale sun intensity to three.js physical units (Lambert BRDF is 1/π).
   */
  private lightingConfig = {
    standardLightScale: Math.PI,
    ambientStrength: 1.0,
    shadowExtent: 45,
    shadowDistance: 120,
  }
  /** level_01.glb root (lantern anchors, actable trees). */
  private levelRoot: THREE.Object3D | null = null
  /** Level meshes field abilities act on (dead trees, water). */
  private envActables: EnvironmentActables | null = null
  /** Aim a field ability at chosen targets before casting. */
  private fieldTargetMode: FieldTargetMode | null = null
  /** Indoor lanterns (LIGHT_* anchors in level_01.glb). */
  private localLights: LocalLightSystem | null = null
  /** Sun shafts through windows / canopy (shadow-map raymarch, ¼ res). */
  private godRays: GodRaySystem | null = null
  private adaptiveQualitySettings: QualitySettings | null = null
  /** Debug toggle for the god rays (the quality tier can still turn them off). */
  private godRayUserEnabled = true
  /** Shader-scale sun intensity (0 at night), as pushed to the custom shaders. */
  private sunShaderIntensity = 1
  /** 0 by day, 1 at night (player spotlight, lanterns). */
  private nightFactor = 0
  private readonly _shadowRight = new THREE.Vector3()
  private readonly _shadowUp = new THREE.Vector3()
  private readonly _shadowTarget = new THREE.Vector3()
  
  // Initialization flag
  private isInitialized: boolean = false
  private deferredStartupTask: Promise<void> | null = null
  
  // Timing for delta time calculation
  private lastTime: number = 0
  private frameCount: number = 0
  private lastValidViewport: { width: number; height: number } = {
    width: Math.max(window.innerWidth, 1),
    height: Math.max(window.innerHeight, 1)
  }
  
  // All objects now managed via ObjectManager - no legacy references needed
  
  // Sky system
  private sky: Sky | null = null
  private sun: THREE.Vector3 = new THREE.Vector3()
  private skyConfig: SkyConfig = {
    turbidity: 7,
    rayleigh: 2.2,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.7,
    elevation: 2,
    azimuth: 180,
    exposure: 1.0 // direct-render path only; the retro pass has its own exposure
  }
  
  // Debug system
  private debugState: DebugState = {
    active: false,
    stats: null,
    debugGUIManager: null,
    helpers: [],
    freezeSun: false,
  }

  /** Shared mutable config for the sun day/night cycle — referenced by DebugGUIManager. */
  private sunCycle = { frozen: false, speed: 0.0001 }

  constructor(
    private container: HTMLElement,
    private cameraConfig: CameraConfig,
    private rendererConfig: RendererConfig,
    private sceneConfig: SceneConfig
  ) {
    // Distance → neutral grey for built-in materials (before any shader compiles)
    installAerialFogChunk()
    this.deviceType = this.detectDeviceType()
    this.inputMethods = this.detectInputMethods()
    this.activeInputMode = this.inputMethods.includes('touch') ? 'touch' : 'keyboard'
    this.animationSystem = new AnimationSystem()
    
    // Initialize management systems (scene will be initialized in init())
    this.configManager = new ConfigManager()
    
    // NOTE: Do NOT call this.init() here.
    // The constructor runs at module-import time (singleton), but init() is
    // called explicitly by initializeGame() after the title screen is ready.
    // Calling it here would race with the initializeGame() call and double-
    // initialise everything (two renderers, two scenes, black screen).
  }

  public async init(onProgress?: (text: string) => void): Promise<void> {
    // Prevent double initialization
    if (this.isInitialized) {
      console.log('⚠️ Game already initialized, ensuring animation loop is running...')
      // Make sure animation is running
      if (!this.lastTime) {
        this.lastTime = performance.now()
        this.animate()
      }
      return
    }
    
    this.detectDeviceType()
    this.detectInputMethods()
    
    this.initScene()
    this.initCamera()
    this.initRenderer()
    this.initControls()
    
    // Initialize ObjectManager after scene is created
    this.objectManager = new ObjectManager(this.scene, this.configManager)
    
    // Initialize new modular systems
    this.collisionSystem = new CollisionSystem()
    this.cameraManager = new CameraManager(this.scene, this.renderer, this.container)
    this.cameraManager.setModalRecoveryCallback((reason) => {
      this.recoverGraphicsPipeline(reason)
    })
    this.parameterManager = new ParameterManager()
    this.parameterGUI = new ParameterGUI(this.parameterManager, {
      container: this.container,
      position: { top: '0px', right: '320px' },
      width: 300
    })
    // Initialize HUD system
    this.hudSystem = new HUDSystem()
    
    // Set up pause overlay hide callback
    this.pauseOverlay.onHide(() => {
      this.pauseManager.setPaused(false)
      // Flush held keys so the key that dismissed the overlay (Enter/Space/Escape)
      // does not also trigger a jump or attack on the first gameplay frame.
      this.playerController.flushKeys()
    })
    
    // Initialize Input system
    this.inputSystem = new InputSystem(this.renderer.domElement as HTMLCanvasElement)
    
    // Parameter integration will be initialized after all systems are created
    
    // Initialize player controller with collision system and camera manager
          this.playerController = new PlayerController(
        this.scene, 
        this.collisionSystem, 
        this.cameraManager,
        this.landSystem?.getLandUniforms(), // Pass land lighting uniforms
        { ...PLAYER_DEFAULTS }
      )
      // Wire audio so footstep SFX plays in-world
      if (this.soundSystem) this.playerController.setSoundSystem(this.soundSystem)
      this.playerController.setStepListener(() => {
        this.moonCycle.addStep()
        this.partyRoster.regen(0.25)
      })
      this.moonHUD = new MoonPhaseHUD(this.moonCycle)
      this.moonCycle.onChange(phase => {
        console.log(`🌙 Moon: ${this.moonCycle.describe()}`)
        void this.soundSystem.preloadBattleTheme(phase)
      })
      // Debug: party() → roster, recruit('ember'|'vesper'|'sol'), partyReset(), gold(n)
      {
        const w = window as unknown as Record<string, unknown>
        w.party = () => this.partyRoster.describe()
        w.recruit = (id: AllyId) => {
          if (!ALLY_IDS.includes(id)) return `Unknown ally. Try: ${ALLY_IDS.join(', ')}`
          this.recruitAlly(id)
          this.npcAISystem?.regroupParty()
          return this.partyRoster.describe()
        }
        w.partyReset = () => {
          this.partyRoster.dismissAll()
          this.gameFlags.setQuestStage('sol_task', 0)
          this.gameFlags.setQuestStage('sol_kills', 0)
          for (const id of ALLY_IDS) this.refreshRecruitDialogue(id)
          return this.partyRoster.describe()
        }
        w.partyHeal = () => { this.partyRoster.restoreAll(); this.playerStats.setHP(this.playerStats.getMaxHP()); return this.partyRoster.describe() }
        w.gold = (n = 30) => { this.itemSystem?.addItem('gold_coin', n); return `Gold: ${this.itemSystem?.findSlot('gold_coin')?.quantity ?? 0}` }
      }
      // Debug: moon() → state, moon('eclipse'|'new'|…) → jump, moon(+n) → advance n phases
      ;(window as unknown as Record<string, unknown>).moon = (arg?: MoonPhase | number | 'reset') => {
        if (arg === 'reset') this.moonCycle.reset()
        else if (typeof arg === 'number') this.moonCycle.advancePhases(arg)
        else if (arg) this.moonCycle.setPhase(arg)
        return this.moonCycle.describe()
      }
    
    // Initialize gamepad handler and connect to player controller
    this.gamepadHandler = this.inputSystem.createGamepadHandler((input) => {
      if (!this.gameplayInputEnabled) return
      if (this.isGamepadInputActive(input)) {
        this.setActiveInputMode('gamepad')
      }
      // The save slot picker polls the pad itself; keep the world neutral.
      if (isSlotPickerOpen()) {
        this.playerController.handleGamepadInput(this.getNeutralGamepadInput())
        return
      }
      // Global pause is the top layer: only Start passes through (PauseOverlay polls its own nav).
      if (this.pauseManager.getPaused()) {
        this.playerController.handleGamepadInput(this.getNeutralGamepadInput())
        if (input.menu) this.togglePause()
        return
      }
      const modalActive = (this.dialogueManager?.isDialogueActive() ?? false) || (this.battleSystem?.isBattleActive() ?? false) || (this.itemPickupSystem?.isBusy() ?? false)
      const modalConsumed = this.handleModalGamepadInput(input)
      if (modalActive || modalConsumed) {
        // A / B still held when the modal closes must not confirm/fight/jump in the world.
        this.gamepadHoldLatch.confirm = input.jump
        this.gamepadHoldLatch.fight = input.action
        const neutral = this.getNeutralGamepadInput()
        // Aiming a field ability: the right stick still orbits the camera (snap-lock)
        if (this.fieldTargetMode?.isActive()) neutral.camera.copy(input.camera)
        this.playerController.handleGamepadInput(neutral)
      } else {
        this.gamepadHoldLatch.confirm = this.gamepadHoldLatch.confirm && input.jump
        this.gamepadHoldLatch.fight = this.gamepadHoldLatch.fight && input.action
        const latched = this.gamepadHoldLatch.confirm || this.gamepadHoldLatch.fight
        this.playerController.handleGamepadInput(latched
          ? { ...input, jump: input.jump && !this.gamepadHoldLatch.confirm, action: input.action && !this.gamepadHoldLatch.fight }
          : input)
      }
      
      // Handle menu/pause button (start button)
      if (input.menu) {
        traceInputCommand({ source: 'gamepad', target: 'main', command: 'menu/pause', result: 'executed' })
        console.log('🎮 Menu/Pause button pressed (gamepad)')
        this.togglePause()
      }

      // X — quick-menu ring toggle; Y — system Menu toggle. The modal handler already
      // handled these when it closed something this frame (modalConsumed).
      if (!modalConsumed && input.quickMenuPressed) this.toggleQuickMenu('gamepad')
      if (!modalConsumed && input.systemMenuPressed) this.toggleSystemMenu('gamepad')
      // Select — party skit "where to next?" (keyboard T); again skips it
      if (input.skitPressed) this.partySkits?.toggle('gamepad')
      // RB / LB — cycle the field party leader (keyboard O / U)
      if (!modalActive && !modalConsumed && (input.leaderNextPressed || input.leaderPrevPressed)) {
        this.leaderSwap?.cycle(input.leaderNextPressed ? 1 : -1, 'gamepad')
      }
    })
    this.inputSystem.addHandler(this.gamepadHandler)
    
    // Register camera with ObjectManager for persistence
    this.objectManager.registerCamera(this.camera, this.controls)
    
    // Auto-save camera state when controls change
    this.controls.addEventListener('change', () => {
      this.objectManager.saveCameraState()
    })
    
            // console.log('📷 Camera registered with ObjectManager for persistence')
    
    // Initialize ConsoleCommands with app reference
    this.footIK = new FootIKSystem(this.collisionSystem, this.scene)
    this.consoleCommands = new ConsoleCommands({
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      objectManager: this.objectManager,
      animationSystem: this.animationSystem,
      configManager: this.configManager,
      collisionSystem: this.collisionSystem,
      retroPostProcessing: this.retroPostProcessing,
      cameraManager: this.cameraManager,
      playerController: this.playerController,
      oceanLODSystem: this.oceanLODSystem,
      landSystem: this.landSystem,
      deviceType: this.deviceType,
      inputMethods: this.inputMethods,
      parameterManager: this.parameterManager,
      parameterGUI: this.parameterGUI,
      footIK: this.footIK,
    })
    
    // Register global console commands
    this.consoleCommands.registerGlobalCommands()
    
    // Set up locked position checker for animation system (using ObjectManager)
    this.animationSystem.setLockedPositionChecker((uuid: string) => this.objectManager.getLockedPositions().has(uuid))
    
    await this.createContent(onProgress)
    
    this.setupEventListeners()
    this.animate()
    
    this.animationSystem.start()

    // Character animation system — bones renamed in Blender to match UAL naming
    this.initCharacterAnimations()

    // NPC crowd system — spawn 33 NPCs after animations are registered.
    // initializeGame() awaits npcReady before applying START / CONTINUE.
    this.npcReady = this.initNPCSystem()
    
    // Configure adaptive quality system
    adaptiveQuality.setCallback((tier, settings) => this.applyQualitySettings(tier, settings))
    adaptiveQuality.initBatteryMonitor()

    // Mark as initialized
    this.isInitialized = true
    console.log('✅ Game initialization complete')
    
    // Initialize debug system after all other systems are ready
    this.initDebugSystem()
    
    // Show initial help overlay
    this.showInitialHelp()
  }

  /**
   * Initialize the character animation system.
   * Registers the Quaternius Universal Animation Library set and, once the
   * player model is ready, binds an AnimationStateMachine to the player.
   */
  private async initCharacterAnimations(): Promise<void> {
    try {
      // Register the Quaternius UAL packed animation set (single GLB with 45 clips)
      const registry = AnimationClipRegistry.getInstance()
      registry.registerQuaterniusPackedSet('/models/animations/quaternius', 'UAL1_Standard.glb')

      // Wait briefly for the player model to finish loading, then register it
      const playerModel = this.playerController.getMesh()
      if (playerModel) {
        await this.setupPlayerAnimations(playerModel)
      } else {
        // Model not ready yet — retry after a short delay
        const retryInterval = setInterval(async () => {
          const mesh = this.playerController.getMesh()
          if (mesh) {
            clearInterval(retryInterval)
            await this.setupPlayerAnimations(mesh)
          }
        }, 500)
        // Give up after 10 seconds
        setTimeout(() => clearInterval(retryInterval), 10000)
      }
    } catch (error) {
      console.warn('⚠️ Character animation system init skipped (animations will load when GLB files are placed in public/models/animations/quaternius/):', error)
    }
  }

  /**
   * Keep foot IK registered for following party members only. Cheap per frame:
   * the IK map changes only when membership or an ally's model changes.
   */
  private syncPartyFootIK(): void {
    const ik = this.footIK
    if (!ik || !this.npcSystem) return
    for (const id of ALLY_IDS) {
      const npcId = ALLY_DEFS[id].npcId
      const npc = this.npcSystem.getNPC(npcId)
      const want = !!npc && this.partyRoster.isFollowing(id)
      if (!want) {
        if (ik.has(npcId)) ik.unregister(npcId)
        continue
      }
      if (ik.getRoot(npcId) === npc!.model || this.footIKSkipped.has(npcId)) continue
      ik.unregister(npcId)
      if (!ik.register(npcId, npc!.model, () => {
        const n = this.npcSystem?.getNPC(npcId)
        if (!n || n.state === 'dead' || n.animParams.isSwimming || !n.animParams.isGrounded) return false
        if (this.battleSystem?.isBattleActive() ?? false) return false
        return FOLLOWER_IK_STATES.has(n.stateMachine?.getCurrentState() ?? '')
      })) {
        // No UAL legs: remember the miss so we don't retry every frame
        this.footIKSkipped.add(npcId)
      }
    }
  }
  private readonly footIKSkipped = new Set<string>()

  /**
   * Bind the character animation system to a player model.
   */
  private async setupPlayerAnimations(playerModel: THREE.Object3D): Promise<void> {
    try {
      // Stop the pose-baking mixer that ObjectLoader created (if any) so it
      // doesn't compete with the CharacterAnimationSystem's new mixer.
      if (playerModel.userData._poseMixer) {
        const poseMixer = playerModel.userData._poseMixer as THREE.AnimationMixer
        poseMixer.stopAllAction()
        poseMixer.uncacheRoot(playerModel)
        delete playerModel.userData._poseMixer
      }

      await this.characterAnimationSystem.registerCharacter({
        id: 'player',
        model: playerModel,
        animationSetId: 'quaternius-universal',
        defaultCrossfadeDuration: 0.25,
        // boneRemap removed — character bones renamed in Blender to match UAL directly
      }, true)

      // Create the state machine — pass a getter that reads the FSM's own
      // internal params (updated each frame via setParams in the update loop)
      const config = createPlayerStateMachineConfig('player', () => {
        return this.playerAnimStateMachine!.getParams() as AnimStateParams
      })
      this.playerAnimStateMachine = new AnimationStateMachine(this.characterAnimationSystem)
      this.playerAnimStateMachine.configure(config)

      // Create animation browser (toggle with ` key)
      this.animationBrowser = new AnimationBrowser(
        this.characterAnimationSystem,
        'player',
        (browsing) => {
          // Disable state machine while browsing so it doesn't override manual clip selection
          if (this.playerAnimStateMachine) {
            this.playerAnimStateMachine.setEnabled(!browsing)
          }
        }
      )

      // Foot IK: plant feet on stairs / slopes during grounded locomotion
      const IK_STATES = new Set(['idle', 'walk', 'run', 'sprint', 'walk_backward', 'run_backward', 'strafe_left', 'strafe_right', 'push', 'land'])
      this.footIK?.unregister('player')
      this.footIK?.register('player', playerModel, () =>
        this.playerController.getLocomotionGrounded() &&
        !(this.battleSystem?.isBattleActive() ?? false) &&
        IK_STATES.has(this.playerAnimStateMachine?.getCurrentState() ?? ''))

      console.log('✅ Player character animation system ready (press ` to open animation browser)')
    } catch (error) {
      console.warn('⚠️ Player animation binding skipped (animation GLB files not found):', error)
    }
  }

  /**
   * Initialize NPC crowd, AI, and dialogue systems.
   */
  private async initNPCSystem(): Promise<void> {
    try {
      this.npcSystem = new NPCSystem(this.scene, this.collisionSystem, this.characterAnimationSystem)
      // NPCs float and swim in deep water by the player's rules
      this.npcSystem.setWaterSystem(this.waterSystem)
      await this.npcSystem.initialize()
      await this.npcSystem.spawnCrowd(10, 40)

      this.npcAISystem = new NPCAISystem(
        this.npcSystem,
        this.collisionSystem,
        this.characterAnimationSystem,
      )
      this.npcAISystem.initAll()

      // Spawn 3 formation squads — each group moves together as a unit
      await this.npcAISystem.spawnFormationGroup('unit-red',   'red',   new THREE.Vector3(-22, 0, -22), 4, 3)
      await this.npcAISystem.spawnFormationGroup('unit-green', 'green', new THREE.Vector3( 22, 0, -22), 4, 3)
      await this.npcAISystem.spawnFormationGroup('unit-blue',  'blue',  new THREE.Vector3(  0, 0,  28), 4, 3)

      // Recruitable party members (orange / purple / yellow), scattered across the island
      await this.spawnRecruits()

      // Register all NPCs with distance LOD system
      for (const npc of this.npcSystem.getAllNPCs()) {
        this.distanceLOD.registerNPC(npc.model)
      }

      // Characters that can block a dialogue / battle shot (CameraOcclusion)
      const occlusionPlayerFeet = new THREE.Vector3()
      this.cameraManager.setOcclusionActorProvider(() => {
        const actors: OcclusionActor[] = []
        if (this.playerController) {
          occlusionPlayerFeet.copy(this.playerController.getPosition())
          occlusionPlayerFeet.y -= 0.9 // capsule centre → feet
          actors.push({ id: 'player', feet: occlusionPlayerFeet, object: this.playerController.getMesh() })
        }
        for (const npc of this.npcSystem?.getAllNPCs() ?? []) {
          if (this.npcSystem?.isDefeated(npc.id)) continue
          actors.push({ id: npc.id, feet: npc.position, object: npc.model })
        }
        return actors
      })

      // Give PlayerController awareness of NPCs and scene objects for tap-to-navigate.
      this.playerController.setNPCSystem(this.npcSystem)
      this.playerController.setObjectManager(this.objectManager)

      // Dialogue manager
      this.dialogueManager = new DialogueManager(
        this.npcSystem,
        this.npcAISystem,
        this.characterAnimationSystem,
      )
      this.dialogueManager.setCameraManager(this.cameraManager)
      this.dialogueManager.setInputMode(this.activeInputMode)
      this.dialogueManager.setPauseChecker(() => this.pauseManager.getPaused())
      this.dialogueManager.enable()

      this.battleSystem = new BattleSystem(
        this.npcSystem,
        this.npcAISystem,
        this.characterAnimationSystem,
      )
      this.battleSystem.setScene(this.scene)
      this.battleSystem.setOceanVisibility((visible) => this.oceanLODSystem?.setVisible(visible))
      this.battleSystem.setPlayerStats(this.playerStats)
      this.battleSystem.setCameraManager(this.cameraManager)
      this.battleSystem.setDialogueManager(this.dialogueManager)
      this.battleSystem.setPlayerController(this.playerController)
      this.battleSystem.setSoundSystem(this.soundSystem)
      this.battleSystem.setMoonPhaseSource(() => this.moonCycle.getPhase())
      this.battleSystem.setPartyRoster(this.partyRoster)
      this.battleSystem.setGroundSampler((x, z, probeY) => this.collisionSystem.getGroundHeight(x, z, probeY))
      this.battleSystem.setWaterSampler((x, z) => this.waterSystem.sample(x, z)?.meanY ?? null)
      this.battleSystem.setEnemyDefeatedListener((_id, npcClass) => this.onEnemyDefeatedForQuests(npcClass))
      this.battleSystem.setItemSystem(this.itemSystem)
      this.battleSystem.setInputMode(this.activeInputMode)
      this.battleSystem.setPauseCallback(() => this.togglePause())
      this.battleSystem.enable()

      // Animation-synced battle camera sequencer
      this.battleAnimSync = new BattleAnimSync(this.characterAnimationSystem)
      this.battleAnimSync.setBattleCameraController(this.cameraManager.getBattleCameraController())
      registerDefaultSyncPoints(this.battleAnimSync)
      this.battleSystem.setAnimSync(this.battleAnimSync)

      // Menu Event system — always constructed alongside NPC systems
      this.menuSystem = new MenuSystem(this.scene, this.cameraManager, this.playerController)
      this.menuSystem.setOceanVisibility((visible) => this.oceanLODSystem?.setVisible(visible))
      if (this.soundSystem) this.menuSystem.setSoundSystem(this.soundSystem)
      // Menu Event VITALS card reads live HP/level/EXP tracked by BattleSystem

      // Inventory display — circular 3-D item browser
      this.inventoryDisplay = new InventoryDisplay(
        this.scene,
        this.itemSystem,
        this.cameraManager,
        this.playerController,
      )
      this.inventoryDisplay.setPauseChecker(() => this.pauseManager.getPaused())
      this.menuSystem.setPauseChecker(() => this.pauseManager.getPaused())
      this.inventoryDisplay.setInputMode(this.activeInputMode)
      this.inventoryDisplay.setPlayerStats(this.playerStats)
      if (this.soundSystem) this.inventoryDisplay.setSoundSystem(this.soundSystem)

      // Wire inventory display into battle system for item browsing during combat
      this.battleSystem.setInventoryDisplay(this.inventoryDisplay)

      // Ability system — one verb vocabulary shared by the battle and field loops
      this.abilityRuntime = new AbilityRuntime({
        scene: this.scene,
        collision: this.collisionSystem,
        climb: this.climbSystem,
        player: this.playerController,
        npcs: this.npcSystem,
        ai: this.npcAISystem,
        battle: this.battleSystem,
        items: this.itemSystem,
        stats: this.playerStats,
        oceanLevel: OCEAN_LEVEL,
      })
      this.inventoryDisplay.setItemEffectHook(effects => this.abilityRuntime?.abilities.applyItemEffects(effects))
      this.abilityRuntime.installWindowHelpers()
      this.abilityRuntime.registerDebugPanel()
      this.inventoryDisplay.setAbilitySource(this.abilityRuntime.createQuickAbilitySource())

      // Ability VFX + cast choreography (spell / shot / item) — one presenter for both loops
      this.vfxSystem = new VFXSystem(this.scene)
      this.vfxSystem.setCameraProvider(() => this.cameraManager.getCamera())
      this.vfxSystem.setSceneLightUniforms(this.landSystem?.getLandUniforms())
      this.vfxSystem.warmUpSpells()
      this.castPresenter = new AbilityCastPresenter({
        vfx: this.vfxSystem,
        anim: this.characterAnimationSystem,
        setPlayerAnimLocked: locked => this.playerAnimStateMachine?.setEnabled(!locked),
      })
      this.battleSystem.setCastPresenter(this.castPresenter, this.vfxSystem)
      this.abilityRuntime.setCastPresenter(this.castPresenter, this.vfxSystem)
      ;(window as any).vfx = this.vfxSystem
      ;(window as any).castPresenter = this.castPresenter

      // Field target mode: aim abilities at interactables, dead trees and water
      this.envActables = new EnvironmentActables(
        this.abilityRuntime.field, this.collisionSystem, this.waterSystem, this.distanceLOD, this.localLights,
      )
      if (this.levelRoot) {
        const n = this.envActables.registerLevel(this.levelRoot)
        if (n) console.log(`🔥 ${n} dead trees can be set on fire`)
      }
      this.fieldTargetMode = new FieldTargetMode({
        abilities: this.abilityRuntime.abilities,
        runtime: this.abilityRuntime,
        field: this.abilityRuntime.field,
        env: this.envActables,
        player: this.playerController,
        vfx: this.vfxSystem,
        camera: () => this.cameraManager.getCamera(),
        canvas: this.renderer.domElement,
        playSfx: id => this.soundSystem?.playUISfx(id),
        onBack: () => this.inventoryDisplay?.open('navigation', undefined, { startTier: 'abilities' }),
        aim: {
          getYaw: () => this.cameraManager.getThirdPersonYaw(),
          aimAt: p => this.cameraManager.aimAt(p),
          isSweeping: () => this.cameraManager.isAimSweeping(),
        },
      })
      this.inventoryDisplay.setFieldTargeter(id => this.fieldTargetMode?.begin(id) ?? false)
      this.menuSystem.addCard(createAbilitiesMenuCard(this.abilityRuntime.abilities), 2)
      // LOADOUT — choose Quick Menu (field) / battle ring contents and the equipped weapon
      this.menuSystem.addCard(createLoadoutMenuCard({
        inventory: this.inventoryDisplay,
        items: this.itemSystem,
        playSfx: id => this.soundSystem?.playUISfx(id),
      }), 3)
      // MACRO — one round of party commands, run in battle with MCR / J, repeated by AUTO / I
      this.menuSystem.addCard(createMacroMenuCard({
        abilities: this.abilityRuntime.abilities,
        items: this.itemSystem,
        roster: this.partyRoster,
        playSfx: id => this.soundSystem?.playUISfx(id),
      }), 4)
      // PARTY — rotate through members on a 3D turntable: stats, battle abilities, field kit, LEAD
      {
        const abilities = this.abilityRuntime.abilities
        // Character previews: PARTY card turntable + the wide Deep Menu's centre stage
        const previewSource = {
          createModel: (look: string | null) => this.npcSystem?.createPreviewModel(look as never) ?? null,
          getIdleClip: () => {
            const ids = [...ALLY_IDS.map(id => ALLY_DEFS[id].npcId), ...(this.npcSystem?.getAllNPCs().map(n => n.id) ?? [])]
            for (const id of ids) {
              const clip = this.characterAnimationSystem.getAction(id, 'idle')?.getClip()
              if (clip) return clip
            }
            return null
          },
        }
        this.menuSystem.setStageModelSource(previewSource)
        this.menuSystem.addCard(createPartyMenuCard({
          roster: this.partyRoster,
          abilities,
          getPlayerHP: () => ({ hp: this.playerStats.getHP(), max: this.playerStats.getMaxHP() }),
          getPlayerLevel: () => this.battleSystem?.getPlayerLevel() ?? 1,
          createModel: previewSource.createModel,
          getIdleClip: previewSource.getIdleClip,
          setLeader: (id: MemberId) => !this.playerController.isSwimming() && (this.leaderSwap?.setLeader(id, true) ?? false),
          playSfx: id => this.soundSystem?.playUISfx(id),
        }), 1)
      }
      this.menuSystem.setInputMode(this.activeInputMode)
      // Universal confirm/fight must not leak into the world while a menu owns input.
      this.playerController.setContextInputBlocker(() =>
        (this.inventoryDisplay?.isInventoryActive() ?? false) ||
        (this.menuSystem?.isMenuActive() ?? false) ||
        (this.abilityRuntime?.isPickerOpen() ?? false) ||
        isSlotPickerOpen() ||
        this.pauseManager.getPaused())

      // Starter items (a new journey resets to these; CONTINUE replaces them)
      this.giveStarterItems()

      // Item placement: loot tables + spawn points are data, never hardcoded to an object/location.
      // See docs/ITEM_SYSTEM.md for the full Item Definition / Spawn Point / Loot Table architecture.
      this.lootTables.registerMany([forestCommonLoot, forestHardLoot])
      this.spawnSystem = new SpawnSystem(this.scene, this.itemSystem, this.lootTables, this.gameFlags)
      this.spawnSystem.registerSpawnPoints(whisperingForestSpawns as any)
      this.spawnSystem.activateLevel('whispering_forest')
      this.spawnSystem.printValidation()

      // World item pickup: '!' prompt → confirm → pick_up anim → centre-screen showcase → confirm
      this.itemPickupSystem = new ItemPickupSystem({
        scene: this.scene,
        itemSystem: this.itemSystem,
        spawnSystem: this.spawnSystem,
        playerController: this.playerController,
        cameraManager: this.cameraManager,
        characterAnimationSystem: this.characterAnimationSystem,
        setPlayerAnimLocked: (locked) => this.playerAnimStateMachine?.setEnabled(!locked),
      })
      this.itemPickupSystem.setPauseChecker(() => this.pauseManager.getPaused())
      this.itemPickupSystem.setInputMode(this.activeInputMode)
      if (this.soundSystem) this.itemPickupSystem.setSoundSystem(this.soundSystem)
      this.playerController.setPickupManager(this.itemPickupSystem)

      // Jump spots — the only place the player jumps (no auto-jump); last in the confirm chain
      this.jumpSpots = new JumpSpotSystem((jumpSpotsConfig as unknown as { spots: JumpSpotDef[] }).spots, {
        player: this.playerController,
        scene: this.scene,
        groundAt: (x, z, probeY) => this.collisionSystem.getGroundHeight(x, z, probeY),
        isFieldFree: () => this.isFieldFree(),
      })
      this.playerController.setJumpManager(this.jumpSpots)

      installCameraRigDebug(this.cameraManager, this.scene, () => {
        const p = this.playerController.getPosition()
        return p.setY(p.y - 0.9)
      })
      this.consoleCommands?.setJumpSpotSystem(this.jumpSpots)

      // Potion scatter — procedurally sprinkles potions across the level (data-driven, see SpawnSystem)
      this.potionScatterSystem = new PotionScatterSystem(this.spawnSystem, this.lootTables, this.itemSystem, this.collisionSystem)
      this.potionScatterSystem.scatter({ level: 'whispering_forest', count: 25, center: [0, 0], radius: 60, minSpacing: 5, respawnHours: 12 })

      if (this.consoleCommands) {
        this.consoleCommands.setSpawnSystem(this.spawnSystem, this.itemSystem, this.lootTables, this.gameFlags)
        this.consoleCommands.setPotionScatterSystem(this.potionScatterSystem)
      }

      window.addEventListener('dialogue-to-battle', (event: Event) => {
        const customEvent = event as CustomEvent<{ npcId: string }>
        const npcId = customEvent.detail?.npcId
        if (!npcId) return
        this.battleSystem?.consumePendingScriptedBattle(npcId)
      })

      window.addEventListener('dialogue-ended', (event: Event) => {
        const customEvent = event as CustomEvent<{ npcId: string | null; scriptedBattleQueued: boolean }>
        if (customEvent.detail?.scriptedBattleQueued) return
        this.battleSystem?.suppressHostileAutoTrigger()
      })

      this.refreshMobileControlState()

      // Link dialogue system to player controller for contextual action button
      this.playerController.setDialogueManager(this.dialogueManager)
      this.playerController.setBattleManager(this.battleSystem)

      // Register sample dialogue trees for a handful of NPCs
      this.registerSampleDialogues()

      // Save Keeper, party trials, field leader swap, save participants
      await this.setupSaveAndParty()

      console.log('✅ NPC systems initialized (10 NPCs, AI, dialogue)')
    } catch (error) {
      console.warn('⚠️ NPC system init failed:', error)
    }
  }

  /**
   * Register example dialogue trees so the player can test interaction.
   */
  // ==========================================================================
  // PARTY — recruitable allies (docs/PARTY_AND_TURNS.md)
  // ==========================================================================

  /** Hand-picked spots; each snaps to the nearest dry ground within a few metres. */
  private static readonly RECRUIT_SPOTS: Record<AllyId, [number, number]> = {
    ember: [34, 10],
    vesper: [-34, 24],
    sol: [-6, -40],
  }

  /** Clips the allies need beyond the NPC defaults (battle + party follow). */
  private static readonly ALLY_CLIPS = [
    'run', 'attack', 'attack_cross', 'hit', 'wave', 'interact',
    'spell_enter', 'spell_idle', 'spell_shoot', 'spell_exit', 'pistol_aim', 'pistol_shoot',
  ]

  private findDryGround(x0: number, z0: number): THREE.Vector3 {
    const isDry = (x: number, z: number): number | null => {
      const g = this.collisionSystem.getGroundHeight(x, z)
      if (!(g > -Infinity)) return null
      const water = this.waterSystem.sample(x, z)
      if (water && g < water.meanY + 0.25) return null
      return g
    }
    for (let r = 0; r <= 24; r += 2) {
      const steps = r === 0 ? 1 : Math.max(8, Math.round(r * 2))
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2
        const x = x0 + Math.cos(a) * r
        const z = z0 + Math.sin(a) * r
        const g = isDry(x, z)
        if (g !== null) return new THREE.Vector3(x, g, z)
      }
    }
    const g = this.collisionSystem.getGroundHeight(x0, z0)
    return new THREE.Vector3(x0, g > -Infinity ? g : 0, z0)
  }

  private async spawnRecruits(): Promise<void> {
    if (!this.npcSystem || !this.npcAISystem) return
    for (const id of ALLY_IDS) {
      const def = ALLY_DEFS[id]
      const [x, z] = IntegratedThreeJSApp.RECRUIT_SPOTS[id]
      const pos = this.findDryGround(x, z)
      await this.npcSystem.spawn({ id: def.npcId, npcClass: def.npcClass, position: pos, rotation: Math.random() * Math.PI * 2 }, IntegratedThreeJSApp.ALLY_CLIPS)
      this.npcAISystem.registerNPC(def.npcId)
      console.log(`🧑‍🤝‍🧑 ${def.name} (${def.npcClass}) waiting at (${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})`)
    }
    this.partyRoster.onChange(() => this.applyPartyFollowers())
    this.applyPartyFollowers()
    // Recruited allies (saved) start the session right behind the player.
    this.npcAISystem.setPlayerPosition(this.playerController.getPosition())
    this.npcAISystem.setPlayerYaw(this.playerController.getFacingYaw())
    this.npcAISystem.regroupParty()
  }

  /** Travelling allies trail the player in slots 0..2; waiting allies stay put. */
  private applyPartyFollowers(): void {
    if (!this.npcAISystem) return
    let slot = 0
    for (const def of Object.values(ALLY_DEFS)) {
      if (this.partyRoster.isFollowing(def.id)) this.npcAISystem.setPartyMember(def.npcId, slot++)
      else if (this.npcAISystem.isPartyMember(def.npcId)) this.npcAISystem.setPartyMember(def.npcId, null)
    }
  }

  private recruitAlly(id: AllyId): void {
    if (!this.partyRoster.recruit(id)) return
    const def = ALLY_DEFS[id]
    this.abilityRuntime?.hud.toast(`${def.name} joined the party!`, 'ok')
    this.soundSystem.playJingle('stats')
    this.refreshRecruitDialogue(id)
  }

  // ==========================================================================
  // SAVE POINTS + FIELD LEADER (docs/SAVE_SYSTEM.md, docs/PARTY_AND_TURNS.md)
  // ==========================================================================

  private giveStarterItems(): void {
    this.itemSystem.addItem('potion', 3)
    this.itemSystem.addItem('ether', 1)
    this.itemSystem.addItem('antidote', 2)
    this.itemSystem.addItem('iron_sword', 1)
    this.itemSystem.addItem('slingshot', 1)
    this.itemSystem.addItem('old_key', 1)
  }

  /** Spawns the Keeper, the party trials and the leader swap, then registers save participants. */
  private async setupSaveAndParty(): Promise<void> {
    if (!this.npcSystem || !this.abilityRuntime || !this.battleSystem) return
    const abilities = this.abilityRuntime.abilities

    // ── Field leader (body swap) ──
    this.leaderSwap = new LeaderSwap({
      roster: this.partyRoster,
      npcSystem: this.npcSystem,
      abilities,
      field: abilities.getField(),
      getPlayerBody: () => this.playerController.getMesh() ?? null,
      getPlayerPosition: () => this.playerController.getPosition(),
      syncPartyMembers: () => this.battleSystem?.syncPartyMembers(),
      canSwap: () => this.canUseFieldAbilities() && !this.playerController.isSwimming() &&
        !(this.abilityRuntime?.isCasting() ?? false) && !isSlotPickerOpen(),
      toast: (msg, tone) => this.abilityRuntime?.hud.toast(msg, tone ?? 'info'),
      puff: (pos, color) => this.spawnPuff(pos, color),
      playSfx: id => this.soundSystem?.playUISfx(id),
      onLeaderChanged: (leader, prev) => {
        for (const id of [leader, prev]) if (id !== 'player') this.refreshRecruitDialogue(id)
      },
    })
    this.battleSystem.onBattleLifecycle(phase => this.leaderSwap?.setSuspended(phase === 'start'))
    ;(window as unknown as Record<string, unknown>).lead = (id?: MemberId) => {
      if (id) this.leaderSwap?.setLeader(id)
      return `Leader: ${this.partyRoster.getLeader()} · candidates: ${this.partyRoster.getLeaderCandidates().join(', ')}`
    }

    // ── Party trials (puzzles for each ally's field kit) ──
    this.spawnPartyTrials()

    // ── Party skits: "where to next?" (Select / T / 💬 chip) ──
    if (this.dialogueManager) {
      const field = abilities.getField()
      this.partySkits = new PartySkits((partySkitsConfig as unknown as { skits: SkitDef[] }).skits, {
        roster: this.partyRoster,
        flags: this.gameFlags,
        dialogue: this.dialogueManager,
        npcSystem: this.npcSystem,
        player: this.playerController,
        charAnim: this.characterAnimationSystem,
        isTrialDone: id => field?.get(`trial-${id}-orb`)?.state === 'taken',
        tokens: () => ({
          kills: String(this.gameFlags.getQuestStage('sol_kills')),
          need: String(IntegratedThreeJSApp.SOL_KILLS_NEEDED),
          leader: this.partyRoster.getLeader() === 'player' ? 'You' : ALLY_DEFS[this.partyRoster.getLeader() as AllyId].name,
        }),
        isFieldFree: () => this.isFieldFree(),
        playSfx: id => this.soundSystem?.playUISfx(id),
      })
      ;(window as unknown as Record<string, unknown>).skitNow = () => this.partySkits?.describe()
    }

    // ── The Keeper ──
    const holo = this.objectManager.getObject('hologram')
    this.savePoints = new SavePointSystem({
      scene: this.scene,
      npcSystem: this.npcSystem,
      config: savePointConfig as SavePointConfig,
      groundAt: (x, z) => this.findDryGround(x, z),
      getPlayerPosition: () => this.playerController.getPosition(),
      getCamera: () => this.cameraManager.getCamera(),
      hasFlag: f => this.gameFlags.hasFlag(f),
      questStage: q => this.gameFlags.getQuestStage(q),
      isRecruited: id => ALLY_IDS.includes(id as AllyId) && this.partyRoster.isRecruited(id as AllyId),
      partySize: () => this.partyRoster.getMemberIds(false).length,
      level: () => this.battleSystem?.getPlayerLevel() ?? 1,
      hologram: holo ? {
        mesh: holo.mesh as THREE.Mesh,
        claim: () => {
          this.animationSystem.removeAnimationsForObject(holo.mesh)
          if (holo.shadowMesh) this.animationSystem.removeAnimationsForObject(holo.shadowMesh)
          holo.mesh.rotation.set(0, 0, 0)
          this.objectManager.lockObject('hologram', true)
        },
      } : null,
    })
    await this.savePoints.spawn()
    this.refreshKeeperDialogue()
    window.addEventListener('dialogue-ended', (e: Event) => {
      if ((e as CustomEvent<{ npcId: string | null }>).detail?.npcId === KEEPER_NPC_ID) this.savePoints?.setTalking(false)
    })

    this.registerSaveParticipants()

    // Console: save(n) / load(n) / slots() / keeper() / keeperGo(id) / keeperHere(id, label) / keeperJSON()
    const w = window as unknown as Record<string, unknown>
    w.save = (slot = 1) => this.saveSystem.save(slot) ? `Recorded in slot ${slot}.` : 'Save failed.'
    w.load = (slot = 1) => this.saveSystem.load(slot) ? `Restored slot ${slot}.` : `Slot ${slot} is empty.`
    w.slots = () => listSlotMeta().map((m, i) =>
      `${i + 1}: ${m ? `${m.location} · Lv ${m.level} · ${formatPlaytime(m.playtimeSec)} · ${new Date(m.savedAt).toLocaleString()}` : '— empty —'}`).join('\n')
    w.keeper = () => this.savePoints?.describe()
    w.keeperGo = (id: string | null) => this.savePoints?.force(id)
    w.keeperHere = (id: string, label?: string) => {
      const json = this.savePoints?.setAnchorHere(id, label) ?? ''
      try { void navigator.clipboard?.writeText(json) } catch { /* ignore */ }
      return `${json}\n(copied — paste into src/config/save-points.json "anchors")`
    }
    w.keeperJSON = () => this.savePoints?.exportConfigJSON()
  }

  private spawnPartyTrials(): void {
    const field = this.abilityRuntime?.abilities.getField()
    if (!field) return
    type Piece = { id: string; kind: string; dx: number; dz: number; hidden?: boolean; data?: Record<string, unknown> }
    const trials = (partyTrialsConfig as unknown as { trials: Array<{ id: string; origin: [number, number]; pieces: Piece[] }> }).trials
    for (const t of trials) {
      const origin = this.findDryGround(t.origin[0], t.origin[1])
      const specs: InteractableSpec[] = t.pieces.map(p => {
        const x = origin.x + p.dx
        const z = origin.z + p.dz
        const g = this.collisionSystem.getGroundHeight(x, z)
        return { id: p.id, kind: p.kind, x, z, y: g > -Infinity ? g : origin.y, hidden: p.hidden, data: p.data as InteractableSpec['data'] }
      })
      field.spawnMany(specs)
    }
  }

  /** Each system that owns progress — applied in this order on load / new game. */
  private registerSaveParticipants(): void {
    const save = this.saveSystem
    const abilities = this.abilityRuntime!.abilities
    const field = abilities.getField()

    save.register({
      key: 'items',
      capture: () => this.itemSystem.exportState(),
      restore: d => this.itemSystem.importState(d as never),
      reset: () => { this.itemSystem.resetInventory(); this.giveStarterItems() },
    })
    save.register({
      key: 'abilities',
      capture: () => abilities.exportState(),
      restore: d => abilities.importState(d as never),
      reset: () => abilities.resetState(),
    })
    save.register({
      key: 'flags',
      capture: () => this.gameFlags.exportState(),
      restore: d => this.gameFlags.importState(d as never),
      reset: () => this.gameFlags.reset(),
    })
    save.register({
      key: 'progress',
      capture: () => ({ level: this.battleSystem?.getPlayerLevel() ?? 1, exp: this.battleSystem?.getExperience() ?? 0 }),
      restore: d => { const p = d as { level?: number; exp?: number }; this.battleSystem?.setProgress(p.level ?? 1, p.exp ?? 0) },
      reset: () => this.battleSystem?.setProgress(1, 0),
    })
    save.register({
      key: 'moon',
      capture: () => this.moonCycle.exportState(),
      restore: d => this.moonCycle.importState(d as never),
      reset: () => this.moonCycle.reset(),
    })
    save.register({
      key: 'party',
      capture: () => this.partyRoster.exportState(),
      restore: d => this.partyRoster.importState(d as never),
      reset: () => this.partyRoster.dismissAll(),
    })
    save.register({
      key: 'field',
      capture: () => field?.exportSpecs().filter(s => s.id?.startsWith('trial-')) ?? [],
      restore: d => { this.spawnPartyTrials(); field?.importStates((d as InteractableSpec[]) ?? []) },
      reset: () => this.spawnPartyTrials(),
    })
    // Burnt dead trees stay burnt (docs/SAVE_SYSTEM.md)
    save.register({
      key: 'env',
      capture: () => ({ burned: this.envActables?.burnedIds() ?? [] }),
      restore: d => this.envActables?.applyBurned((d as { burned?: string[] } | null)?.burned ?? []),
      reset: () => this.envActables?.applyBurned([]),
    })
    save.register({
      key: 'keeper',
      capture: () => this.savePoints?.exportState() ?? null,
      restore: d => this.savePoints?.importState(d as never),
      reset: () => this.savePoints?.reset(),
    })
    save.register({
      key: 'player',
      capture: () => {
        const p = this.playerController.getPosition()
        return { pos: [p.x, p.y, p.z], yaw: this.playerController.getFacingYaw(), hp: this.playerStats.getHP() }
      },
      restore: d => {
        const s = d as { pos?: [number, number, number]; yaw?: number; hp?: number }
        if (s.pos) this.playerController.setPosition(new THREE.Vector3(s.pos[0], s.pos[1] + 0.05, s.pos[2]))
        if (typeof s.yaw === 'number') this.playerController.setFacingYaw(s.yaw)
        this.playerStats.setHP(Math.max(1, s.hp ?? this.playerStats.getMaxHP()))
      },
      reset: () => {
        // New game: on the tower's ground floor, facing the foot of the spiral stair.
        // fromY keeps the query under the tower's floors and dome.
        const sp = NEW_GAME_SPAWN
        const floorY = this.collisionSystem.getGroundHeight(sp.x, sp.z, sp.probeFromY)
        if (Number.isFinite(floorY) && floorY > -5 && floorY < sp.probeFromY) {
          this.playerController.setPosition(new THREE.Vector3(sp.x, floorY + 0.95, sp.z))
        } else {
          const g = this.findDryGround(0, 0)
          this.playerController.setPosition(new THREE.Vector3(g.x, g.y + 0.95, g.z))
        }
        this.playerController.setFacingYaw(sp.yaw)
        this.cameraManager?.setThirdPersonYaw(sp.cameraYaw)
        this.playerStats.setHP(this.playerStats.getMaxHP())
      },
    })
    save.register({
      key: 'time',
      capture: () => ({ playtimeSec: Math.floor(this.playtimeSec) }),
      restore: d => { this.playtimeSec = (d as { playtimeSec?: number })?.playtimeSec ?? 0 },
      reset: () => { this.playtimeSec = 0 },
    })

    save.setMetaProvider(() => ({
      playtimeSec: Math.floor(this.playtimeSec),
      level: this.battleSystem?.getPlayerLevel() ?? 1,
      location: this.savePoints?.getCurrentAnchor()?.label ?? '',
      keeperId: this.savePoints?.getCurrentAnchor()?.id ?? '',
      moonPhase: this.moonCycle.getPhase(),
      members: (() => {
        const leader = this.partyRoster.getLeader()
        const ids = this.partyRoster.getMemberIds(true)
        return [leader, ...ids.filter(m => m !== leader)].map(memberColor)
      })(),
      gold: this.itemSystem.findSlot('gold_coin')?.quantity ?? 0,
    }))

    // After any load / new journey: dialogues, followers, leader looks, camera.
    save.onEvent(e => {
      if (e.type === 'saved') return
      for (const id of ALLY_IDS) this.refreshRecruitDialogue(id)
      this.refreshKeeperDialogue()
      this.applyPartyFollowers()
      // Allies not travelling with you go back to where they were found.
      for (const id of ALLY_IDS) {
        if (this.partyRoster.isFollowing(id)) continue
        const [x, z] = IntegratedThreeJSApp.RECRUIT_SPOTS[id]
        this.npcAISystem?.setHome(ALLY_DEFS[id].npcId, this.findDryGround(x, z))
      }
      this.leaderSwap?.refresh()
      if (this.npcAISystem) {
        this.npcAISystem.setPlayerPosition(this.playerController.getPosition())
        this.npcAISystem.setPlayerYaw(this.playerController.getFacingYaw())
        this.npcAISystem.regroupParty()
      }
      this.playerController.flushKeys()
    })
  }

  /** Called by initializeGame(): START → fresh journey, CONTINUE → slot. */
  public async applyBoot(isNewGame: boolean, slot: number, onProgress?: (text: string) => void): Promise<void> {
    onProgress?.(isNewGame ? 'Preparing a new journey...' : 'Remembering the journey...')
    await this.npcReady
    if (!isNewGame && slot && this.saveSystem.load(slot)) return
    if (!isNewGame) console.warn(`💾 Slot ${slot} could not be loaded — starting a new journey.`)
    this.saveSystem.newGame()
  }

  /** The Keeper's talk-only dialogue: record / remember / rest. */
  private refreshKeeperDialogue(): void {
    if (!this.dialogueManager) return
    const D = DialogueManager
    const end = () => this.dialogueManager?.endDialogue()
    const after = (fn: () => void) => { end(); window.setTimeout(fn, 450) }
    const speaker = 'Keeper'
    const visited = this.savePoints?.exportState().visited.length ?? 0
    const greet = visited > 1
      ? '“Again you find me, traveller. The island moves; so do I. What shall I keep?”'
      : '“A traveller. I keep what the island would forget — your steps, your companions, your scars. What shall I keep?”'
    this.dialogueManager.registerTree(D.createTree('tree-keeper', 'greet', [
      D.node('greet', greet, [
        D.choice('Record the journey.', undefined, undefined, () => after(() => this.openRecordJourney()), 'neutral'),
        D.choice('Remember a journey.', undefined, () => anySaves(), () => after(() => this.openRememberJourney()), 'neutral'),
        D.choice('Let us rest.', 'rested', undefined, () => this.restAtKeeper(), 'neutral'),
        D.choice('Who are you?', 'lore', undefined, undefined, 'neutral'),
        D.choice('Farewell.', undefined, undefined, end, 'escape'),
      ], { speaker, onEnter: () => this.savePoints?.setTalking(true) }),
      D.node('rested', 'Light gathers around your party. Wounds close; the fallen rise.', [], { speaker, isTerminal: true }),
      D.node('lore', '“I was a lighthouse once — or the memory of one. I hold the island\'s record. Where you have been, I can follow.”', [
        D.choice('Record the journey.', undefined, undefined, () => after(() => this.openRecordJourney()), 'neutral'),
        D.choice('Farewell.', undefined, undefined, end, 'escape'),
      ], { speaker }),
    ]), KEEPER_NPC_ID)
  }

  private restAtKeeper(): void {
    this.playerStats.setHP(this.playerStats.getMaxHP())
    this.partyRoster.restoreAll()
    const a = this.abilityRuntime?.abilities
    a?.setEP(a.getMaxEP())
    this.savePoints?.burst()
    this.soundSystem.playJingle('stats')
  }

  private openRecordJourney(): void {
    this.playerController.flushKeys()
    openSlotPicker({
      mode: 'save',
      title: 'RECORD THE JOURNEY',
      highlight: this.saveSystem.getCurrentSlot() || lastUsedSlot(),
      playSfx: id => this.soundSystem?.playUISfx(id),
      onPick: slot => {
        if (this.saveSystem.save(slot)) {
          this.savePoints?.burst()
          this.soundSystem.playJingle('stats')
          this.abilityRuntime?.hud.toast(`Journey recorded · Slot ${slot}`, 'ok')
        } else {
          this.abilityRuntime?.hud.toast('The record failed — storage is unavailable.', 'fail')
        }
      },
    })
  }

  private openRememberJourney(): void {
    this.playerController.flushKeys()
    openSlotPicker({
      mode: 'load',
      title: 'REMEMBER A JOURNEY',
      highlight: this.saveSystem.getCurrentSlot() || lastUsedSlot(),
      confirmLoad: 'Return to that memory? Anything since your last record is lost.',
      playSfx: id => this.soundSystem?.playUISfx(id),
      onPick: slot => this.fadeThrough(() => {
        if (this.saveSystem.load(slot)) this.abilityRuntime?.hud.toast(`Journey remembered · Slot ${slot}`, 'ok')
      }),
    })
  }

  /** Fade to white, run `fn`, fade back (in-game loads). */
  private fadeThrough(fn: () => void): void {
    const el = document.createElement('div')
    el.style.cssText = 'position:fixed;inset:0;z-index:11000;background:#f4f7ff;opacity:0;transition:opacity 0.45s ease;pointer-events:all;'
    document.body.appendChild(el)
    requestAnimationFrame(() => { el.style.opacity = '1' })
    window.setTimeout(() => {
      try { fn() } catch (err) { console.error('💾 load failed', err) }
      window.setTimeout(() => {
        el.style.opacity = '0'
        window.setTimeout(() => el.remove(), 500)
      }, 250)
    }, 480)
  }

  /** Small coloured puff (leader swap). */
  private spawnPuff(pos: THREE.Vector3, color: string): void {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending })
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), mat)
    mesh.position.copy(pos)
    this.scene.add(mesh)
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 450)
      mesh.scale.setScalar(0.4 + t * 2.2)
      mat.opacity = 0.7 * (1 - t)
      if (t < 1) requestAnimationFrame(tick)
      else { this.scene.remove(mesh); mesh.geometry.dispose(); mat.dispose() }
    }
    requestAnimationFrame(tick)
  }

  /** Sol's task: defeat three red hostiles. */
  private static readonly SOL_KILLS_NEEDED = 3

  private onEnemyDefeatedForQuests(npcClass: string): void {
    if (npcClass !== 'red' || this.gameFlags.getQuestStage('sol_task') !== 1) return
    const kills = this.gameFlags.getQuestStage('sol_kills') + 1
    this.gameFlags.setQuestStage('sol_kills', kills)
    if (kills >= IntegratedThreeJSApp.SOL_KILLS_NEEDED) {
      this.gameFlags.setQuestStage('sol_task', 2)
      this.abilityRuntime?.hud.toast("Sol's task is done — return to Sol.", 'ok')
    } else {
      this.abilityRuntime?.hud.toast(`Sol's task: ${kills}/${IntegratedThreeJSApp.SOL_KILLS_NEEDED} red watchers defeated.`, 'info')
    }
    this.refreshRecruitDialogue('sol')
  }

  /**
   * (Re)build a recruitable ally's dialogue for their current quest state.
   * Called at start and whenever their quest or party status changes.
   */
  private refreshRecruitDialogue(id: AllyId): void {
    if (!this.dialogueManager || !this.itemSystem) return
    const D = DialogueManager
    const def = ALLY_DEFS[id]
    const items = this.itemSystem
    const end = () => this.dialogueManager?.endDialogue()
    const register = (start: string, nodes: ReturnType<typeof D.node>[]) =>
      this.dialogueManager!.registerTree(D.createTree(`tree-${def.npcId}`, start, nodes), def.npcId)

    if (this.partyRoster.isRecruited(id) && this.partyRoster.getLeader() === id) {
      // While this ally leads, their body in the line shows the Player.
      register('swap', [
        D.node('swap', `(You fall in behind ${def.name}.) “Your call, ${def.name}. Want me back up front?”`, [
          D.choice('Take the lead back.', undefined, undefined, () => { end(); this.leaderSwap?.setLeader('player', true) }, 'neutral'),
          D.choice(`Keep leading, ${def.name}.`, undefined, undefined, end, 'escape'),
        ], { speaker: 'You' }),
      ])
      return
    }

    if (this.partyRoster.isRecruited(id)) {
      const following = this.partyRoster.isFollowing(id)
      register('ally', [
        D.node('ally', this.allyLine(def, following), [
          following
            ? D.choice('Wait here for a while.', 'waiting', undefined, () => { this.partyRoster.setFollowing(id, false); this.refreshRecruitDialogue(id) }, 'neutral')
            : D.choice('Come with me.', 'coming', undefined, () => { this.partyRoster.setFollowing(id, true); this.refreshRecruitDialogue(id) }, 'neutral'),
          D.choice('Nothing. Let\'s keep moving.', undefined, undefined, end, 'escape'),
        ], { speaker: def.name }),
        D.node('waiting', 'I\'ll hold this spot. Come back for me.', [], { speaker: def.name, isTerminal: true }),
        D.node('coming', 'Right behind you.', [], { speaker: def.name, isTerminal: true }),
      ])
      return
    }

    const joined = D.node('joined', `${def.name} joined the party! ${def.role}.`, [], { speaker: def.name, isTerminal: true })
    const later = D.node('later', 'I\'ll be here.', [], { speaker: def.name, isTerminal: true })

    if (id === 'ember') {
      // Asks for an item.
      register('ask', [
        D.node('ask', "Name's Ember. I hit hard, but fists won't cut it out here. Bring me a real blade — an Iron Sword — or three Wood Planks for a club, and I'll fight at your side.", [
          D.choice('Take my Iron Sword.', 'joined', () => items.hasItem('iron_sword'), () => {
            if (items.isEquipped('iron_sword')) items.toggleEquip('iron_sword')
            items.removeItem('iron_sword', 1)
            this.recruitAlly('ember')
          }, 'mercantile'),
          D.choice('Here are three Wood Planks.', 'joined', () => items.hasItem('wood_plank', 3), () => {
            items.removeItem('wood_plank', 3)
            this.recruitAlly('ember')
          }, 'mercantile'),
          D.choice("I'll find something.", 'later', undefined, undefined, 'escape'),
        ], { speaker: def.name }),
        joined, later,
      ])
      return
    }

    if (id === 'vesper') {
      // Asks for money.
      const fee = 30
      register('ask', [
        D.node('ask', `I'm Vesper. I mend wounds — for a price. ${fee} gold coins and I'll travel with you and keep your party standing.`, [
          D.choice(`Pay ${fee} gold.`, 'joined', () => items.hasItem('gold_coin', fee), () => {
            items.removeItem('gold_coin', fee)
            this.recruitAlly('vesper')
          }, 'mercantile'),
          D.choice("I don't have that much.", 'poor', () => !items.hasItem('gold_coin', fee), undefined, 'neutral'),
          D.choice('Maybe later.', 'later', undefined, undefined, 'escape'),
        ], { speaker: def.name }),
        D.node('poor', 'Then win some fights. Enemies drop coin, and the island hides more.', [], { speaker: def.name, isTerminal: true }),
        joined, later,
      ])
      return
    }

    // Sol — asks for a task, then a return visit.
    const stage = this.gameFlags.getQuestStage('sol_task')
    const kills = this.gameFlags.getQuestStage('sol_kills')
    const need = IntegratedThreeJSApp.SOL_KILLS_NEEDED
    if (stage >= 2) {
      register('done', [
        D.node('done', "You actually did it. Those red watchers won't trouble anyone now. I'm in.", [
          D.choice("Welcome aboard.", 'joined', undefined, () => this.recruitAlly('sol'), 'neutral'),
        ], { speaker: def.name }),
        joined,
      ])
    } else if (stage === 1) {
      register('progress', [
        D.node('progress', `${kills}/${need} red watchers so far. Come back when it's done.`, [
          D.choice("I'm on it.", undefined, undefined, end, 'escape'),
        ], { speaker: def.name }),
      ])
    } else {
      register('ask', [
        D.node('ask', `Sol. Fastest feet on the island. I don't follow just anyone — drive off ${need} of the red watchers, then come back and I'll join you.`, [
          D.choice('Deal.', 'accepted', undefined, () => {
            this.gameFlags.setQuestStage('sol_task', 1)
            this.gameFlags.setQuestStage('sol_kills', 0)
            this.refreshRecruitDialogue('sol')
          }, 'aggressive'),
          D.choice('Not now.', 'later', undefined, undefined, 'escape'),
        ], { speaker: def.name }),
        D.node('accepted', `Good. ${need} of them. I'll be watching.`, [], { speaker: def.name, isTerminal: true }),
        later,
      ])
    }
  }

  private allyLine(def: AllyDefinition, following: boolean): string {
    if (!following) return `${def.name}: Ready to move on?`
    switch (def.id) {
      case 'ember': return 'Point me at something. I\'ll hit it.'
      case 'vesper': return 'Hold still — and try not to get hurt so often.'
      case 'sol': return "Keep up. I'll watch the flanks."
    }
  }

  private registerSampleDialogues(): void {
    if (!this.dialogueManager || !this.battleSystem || !this.npcSystem) return

    // Recruitable allies get quest dialogues instead (refreshed as their quests move on)
    for (const id of ALLY_IDS) this.refreshRecruitDialogue(id)

    // Give every NPC a dialogue tree
    const npcs = this.npcSystem!.getAllNPCs()
    for (let i = 0; i < npcs.length; i++) {
      const npc = npcs[i]
      if (this.npcSystem.isFriendly(npc.id)) continue
      if (npc.npcClass === 'red') {
        const tree = DialogueManager.createTree(`tree-${npc.id}`, 'warning', [
          DialogueManager.node('warning', 'You are close enough. State your business.', [
            DialogueManager.choice('Easy. I am just passing through.', 'stand-down', undefined, undefined, 'neutral'),
            DialogueManager.choice('Back off, or I will make you.', undefined, undefined, () => {
              this.npcSystem!.setHostile(npc.id, true)
              this.dialogueManager!.queueBattleAfterDialogue(npc.id)
              this.dialogueManager!.endDialogue()
            }, 'aggressive'),
            DialogueManager.choice('What do you want from me?', 'challenge', undefined, undefined, 'neutral'),
          ]),
          DialogueManager.node('challenge', 'I watch this part of the island. Give me one reason not to run you off.', [
            DialogueManager.choice('No trouble. I am leaving.', 'stand-down', undefined, undefined, 'escape'),
            DialogueManager.choice('Try it.', undefined, undefined, () => {
              this.npcSystem!.setHostile(npc.id, true)
              this.dialogueManager!.queueBattleAfterDialogue(npc.id)
              this.dialogueManager!.endDialogue()
            }, 'aggressive'),
          ]),
          DialogueManager.node('stand-down', 'Then move. I will give you a few seconds before I reconsider.', [], {
            isTerminal: true,
            onEnter: () => {
              this.npcSystem!.setInteractionCooldown(npc.id, 3000)
            },
          }),
        ])
        this.dialogueManager.registerTree(tree, npc.id)
        continue
      }

      const tree = DialogueManager.createTree(`tree-${npc.id}`, 'greet', [
        DialogueManager.node('greet', `Hello traveller! I'm a ${npc.npcClass} villager.`, [
          DialogueManager.choice('Tell me about this island.', 'about', undefined, undefined, 'neutral'),
          DialogueManager.choice('What do you do here?', 'job', undefined, undefined, 'mercantile'),
          DialogueManager.choice('Goodbye.', 'bye', undefined, undefined, 'escape'),
        ]),
        DialogueManager.node('about', 'This island holds many secrets. Explore the shores and you may find something interesting.', [
          DialogueManager.choice('Thanks!', 'bye', undefined, undefined, 'escape'),
          DialogueManager.choice('Tell me more.', 'more', undefined, undefined, 'neutral'),
        ]),
        DialogueManager.node('job', 'I wander and keep watch. It can be lonely out here.', [
          DialogueManager.choice('I understand. Goodbye.', 'bye', undefined, undefined, 'escape'),
        ]),
        DialogueManager.node('more', 'The crystals on the hilltops glow at night. Nobody knows why.', [
          DialogueManager.choice('Interesting. Goodbye.', 'bye', undefined, undefined, 'escape'),
        ]),
        DialogueManager.node('bye', 'Safe travels, friend!', [], { isTerminal: true }),
      ])
      this.dialogueManager.registerTree(tree, npc.id)
    }
  }

  /**
   * Collect current player state into AnimStateParams for the state machine.
   */
  private getPlayerAnimParams(): AnimStateParams {
    const velocity = this.playerController.getVelocity()
    const speed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z)
    // Coyote-time grounded: one-frame airborne blips on stairs / slope crests
    // must not break walk/run or start the jump/fall chain.
    const isGrounded = this.playerController.getLocomotionGrounded()
    const airTime = this.playerController.getAirTime()
    const launched = this.playerController.wasLaunchedRecently()
    const isMoving = this.playerController.isMoving()
    const isRunning = this.playerController.isRunning()
    const isSprinting = this.playerController.isSprinting()
    const isSwimming = this.playerController.isSwimming()

    return {
      speed,
      isGrounded,
      isJumping: launched && velocity.y > 0 && !isGrounded && !isSwimming,
      isFalling: velocity.y < -3.0 && airTime > 0.2 && !isGrounded && !isSwimming,
      isSwimming,
      isPushing: this.playerController.isPushing(),
      isRunning: isRunning && isMoving && !isSprinting,
      isSprinting: isSprinting && isMoving,
      isAttacking: false,
      // A knocked-out player stays down while the allies fight on.
      isDead: (this.battleSystem?.isBattleActive() ?? false) && this.playerStats.getHP() <= 0,
      movementX: velocity.x,
      movementZ: velocity.z,
    }
  }

  private detectDeviceType(): DeviceType {
    const width = window.innerWidth
    if (width < 768) return DeviceType.MOBILE
    if (width < 1024) return DeviceType.TABLET
    return DeviceType.DESKTOP
  }

  private getViewportSize(): { width: number; height: number } {
    const visualViewport = window.visualViewport
    if (visualViewport) {
      const width = Math.round(visualViewport.width)
      const height = Math.round(visualViewport.height)
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        this.lastValidViewport = { width, height }
        return this.lastValidViewport
      }
    }

    const width = Math.round(window.innerWidth)
    const height = Math.round(window.innerHeight)
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      this.lastValidViewport = { width, height }
      return this.lastValidViewport
    }

    return this.lastValidViewport
  }

  private detectInputMethods(): InputMethod[] {
    const methods: InputMethod[] = []
    if ('ontouchstart' in window) methods.push('touch')
    if (window.matchMedia('(hover: hover)').matches) methods.push('mouse')
    methods.push('keyboard')
    return methods
  }

  private initScene(): void {
    this.scene = new THREE.Scene()
    this.scene.background = this.sceneConfig.backgroundColor
    
    if (this.sceneConfig.fog) {
      this.scene.fog = this.sceneConfig.fog
    }
  }

  private initCamera(): void {
    const { width, height } = this.getViewportSize()
    this.camera = new THREE.PerspectiveCamera(
      this.cameraConfig.fov,
      width / height,
      this.cameraConfig.near,
      this.cameraConfig.far
    )
    this.camera.position.copy(this.cameraConfig.position)
    this.adjustCameraForDevice()
  }

  private adjustCameraForDevice(): void {
    switch (this.deviceType) {
      case DeviceType.MOBILE:
        this.camera.fov = 85
        this.camera.position.z = 8
        break
      case DeviceType.TABLET:
        this.camera.fov = 80
        this.camera.position.z = 6
        break
      case DeviceType.DESKTOP:
        this.camera.fov = 75
        this.camera.position.z = 5
        break
    }
    this.camera.updateProjectionMatrix()
  }

  private initRenderer(): void {
    // Retro mode: disable antialiasing for pixelated look
    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: false, // Disabled for retro pixelated look
        powerPreference: 'high-performance',
        failIfMajorPerformanceCaveat: false, // Allow fallback on mobile
        alpha: false,
        stencil: false
      })
      
      console.log('✅ WebGL Renderer created successfully')
      console.log(`📱 Device type: ${this.deviceType}`)
      console.log(`🎮 WebGL Version: ${this.renderer.capabilities.isWebGL2 ? '2.0' : '1.0'}`)
      console.log(`📊 Max Texture Size: ${this.renderer.capabilities.maxTextureSize}`)
      
    } catch (error) {
      console.error('❌ Failed to create WebGL renderer:', error)
      throw new Error('WebGL not supported on this device')
    }
    
    const { width, height } = this.getViewportSize()
    this.renderer.setSize(width, height)
    // Lower pixel ratio for retro look (optional - can be adjusted)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.0)) // Reduced from 2.0
    
    if (this.rendererConfig.shadows) {
      this.renderer.shadowMap.enabled = true
      // Use basic shadow map for retro look (harder edges)
      this.renderer.shadowMap.type = THREE.BasicShadowMap // Changed from PCFSoftShadowMap
    }
    
    this.container.appendChild(this.renderer.domElement)
    
    // Add WebGL context lost/restored handlers for mobile debugging
    this.renderer.domElement.addEventListener('webglcontextlost', (event) => {
      event.preventDefault()
      console.error('❌ WebGL context lost!')
      console.log('This usually happens on mobile when the browser runs out of GPU memory')
    }, false)
    
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      console.log('✅ WebGL context restored')
      this.recoverGraphicsPipeline('webglcontextrestored')
    }, false)
    
    // Initialize retro post-processing system
    this.retroPostProcessing = new RetroPostProcessingSystem(
      this.renderer,
      this.scene,
      this.camera
    )
    
    // Apply flat shading to all materials for retro look
    this.applyFlatShadingToScene()
  }
  
  /**
   * Apply flat shading to all materials in the scene (for retro look)
   */
  private applyFlatShadingToScene(): void {
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        const material = object.material
        
        if (material instanceof THREE.MeshStandardMaterial) {
          material.flatShading = true
          material.needsUpdate = true
        } else if (material instanceof THREE.MeshLambertMaterial) {
          material.flatShading = true
          material.needsUpdate = true
        } else if (material instanceof THREE.MeshPhongMaterial) {
          material.flatShading = true
          material.needsUpdate = true
        } else if (material instanceof THREE.MeshPhysicalMaterial) {
          // Convert to MeshStandardMaterial with flat shading
          const newMaterial = new THREE.MeshStandardMaterial({
            color: material.color,
            metalness: material.metalness,
            roughness: material.roughness,
            emissive: material.emissive,
            flatShading: true
          })
          object.material = newMaterial
        }
        // Note: MeshBasicMaterial doesn't support flatShading, skip it
      }
    })
  }

  private initControls(): void {
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.05
    
    // Adjust controls based on device - less sensitive for ocean viewing
    if (this.inputMethods.includes('touch')) {
      this.controls.rotateSpeed = 0.5
      this.controls.zoomSpeed = 0.8
    } else {
      this.controls.rotateSpeed = 0.2
      this.controls.zoomSpeed = 0.5
    }
    
    // Limit extreme rotations that can cause ocean clipping
    this.controls.maxPolarAngle = Math.PI * 0.95 // Prevent going too far under
    this.controls.minPolarAngle = Math.PI * 0.05 // Prevent going too far over
    
    // Set reasonable zoom limits for ocean viewing
    this.controls.minDistance = 2
    this.controls.maxDistance = 1000
    
    // console.log('🎮 Controls initialized')
  }

  private static readonly DEBUG_STORAGE_KEY = 'island-crisis.debug'

  private initDebugSystem(): void {
    this.checkDebugMode()
    // Typing #debug into the address bar still works (hash-only edits don't reload).
    window.addEventListener('hashchange', () => this.setDebugActive(window.location.hash === '#debug'))
    
    // Toggle in place: no hash navigation, so the running game is never reloaded.
    ;(window as any).toggleDebug = (force?: boolean) => this.setDebugActive(force ?? !this.debugState.active)
    
    ;(window as any).getPerformanceStats = () => {
      return {
        deviceType: this.deviceType,
        inputMethods: this.inputMethods,
        animationCount: this.animationSystem.getAnimationCount(),
        triangles: this.renderer.info.render.triangles,
        drawCalls: this.renderer.info.render.calls,
        managedObjects: this.objectManager?.getAllObjects().length || 0,
        oceanLODs: this.oceanLODSystem?.getLODLevels().length || 0,
        landPieces: this.landSystem?.getLandPieces().length || 0
      }
    }
    
    // Rendering optimization analysis functions
    ;(window as any).analyzePerformance = () => {
      if (this.consoleCommands) {
        this.consoleCommands.analyzeRenderingPerformance()
      } else {
        console.warn('❌ ConsoleCommands not available')
      }
    }
    ;(window as any).showObjectBreakdown = () => {
      if (this.consoleCommands) {
        this.consoleCommands.showObjectBreakdown()
      } else {
        console.warn('❌ ConsoleCommands not available')
      }
    }
    ;(window as any).simulateInstancing = () => {
      if (this.consoleCommands) {
        this.consoleCommands.simulateInstancing()
      } else {
        console.warn('❌ ConsoleCommands not available')
      }
    }
  }

  private checkDebugMode(): void {
    let stored = false
    try { stored = localStorage.getItem(IntegratedThreeJSApp.DEBUG_STORAGE_KEY) === '1' } catch { /* storage unavailable */ }
    const shouldBeActive = window.location.hash === '#debug' || (window.location.hash === '' && stored)
    this.setDebugActive(shouldBeActive)
  }

  /** Enable/disable the debug editor without touching the page lifecycle. */
  private setDebugActive(active: boolean): void {
    if (active && !this.debugState.active) this.enableDebug()
    else if (!active && this.debugState.active) this.disableDebug()

    try { localStorage.setItem(IntegratedThreeJSApp.DEBUG_STORAGE_KEY, active ? '1' : '0') } catch { /* storage unavailable */ }

    // Keep the URL shareable but use replaceState: it fires no hashchange/navigation.
    const url = new URL(window.location.href)
    const desiredHash = active ? '#debug' : ''
    if (url.hash !== desiredHash) {
      url.hash = desiredHash
      history.replaceState(history.state, '', url.toString())
    }
  }

  private enableDebug(): void {
    this.debugState.active = true
    
    // Create stats
    this.debugState.stats = new Stats()
    this.debugState.stats.dom.style.position = 'absolute'
    // Sit inside the editor's border strips (26px)
    this.debugState.stats.dom.style.bottom = '30px'
    this.debugState.stats.dom.style.right = '30px'
    this.debugState.stats.dom.style.zIndex = '15001'
    this.debugState.stats.dom.style.top = ''
    this.debugState.stats.dom.style.left = ''
    this.container.appendChild(this.debugState.stats.dom)
    
    // Create the tabbed Debug GUI Manager (replaces legacy 4-column GUIs)
    this.debugState.debugGUIManager = new DebugGUIManager(this.container, {
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      cameraManager: this.cameraManager,
      playerController: this.playerController,
      battleAnimSync: this.battleAnimSync ?? undefined,
      battleSystem: this.battleSystem ?? undefined,
      sky: this.sky,
      skyConfig: this.skyConfig,
      ambientLight: this.ambientLight,
      keyLight: this.keyLight,
      fillLight: this.fillLight,
      retroPostProcessing: this.retroPostProcessing,
      landSystem: this.landSystem,
      npcSystem: this.npcSystem,
      collisionSystem: this.collisionSystem,
      spawnSystem: this.spawnSystem ?? undefined,
      potionScatterSystem: this.potionScatterSystem ?? undefined,
      waterSystem: this.waterSystem,
      updateSunPosition: () => this.updateSunPosition(),
      sunCycle: this.sunCycle,
      setHelpersVisible: (visible: boolean) => this.debugState.helpers.forEach(h => { h.visible = visible }),
      disableDebug: () => this.setDebugActive(false),
    })
    this.debugState.debugGUIManager.initialize()
    
    // Add helpers
    this.addHelpers()
    
    // Enable performance monitoring
    performanceMonitor.enable()
    
    logger.info(LogModule.SYSTEM, 'Debug editor enabled (F2 / Ctrl+Shift+D to toggle)')
  }

  private disableDebug(): void {
    this.debugState.active = false
    
    // Remove stats
    if (this.debugState.stats) {
      this.container.removeChild(this.debugState.stats.dom)
      this.debugState.stats = null
    }
    
    // Dispose of tabbed Debug GUI Manager
    if (this.debugState.debugGUIManager) {
      this.debugState.debugGUIManager.dispose()
      this.debugState.debugGUIManager = null
    }
    
    // Hide Parameter GUI (don't dispose, just hide to preserve parameters)
    this.parameterGUI.hide()
    
    // Remove helpers
    this.removeHelpers()
    
    // Disable performance monitoring
    performanceMonitor.disable()
    
    // Hide player debug wireframe
    this.playerController.setDebugVisible(false)
    
    logger.info(LogModule.SYSTEM, 'Debug mode disabled - parameters preserved')
  }

  // Legacy GUI setup methods removed — now handled by DebugGUIManager

  private addHelpers(): void {
    // Grid helper
    const gridHelper = new THREE.GridHelper(20, 20, 0x444444, 0x444444)
    this.scene.add(gridHelper)
    this.debugState.helpers.push(gridHelper)
    
    // Axes helper
    const axesHelper = new THREE.AxesHelper(5)
    this.scene.add(axesHelper)
    this.debugState.helpers.push(axesHelper)
    
    // Camera helper (for seeing camera frustum)
    const cameraHelper = new THREE.CameraHelper(this.camera)
    this.scene.add(cameraHelper)
    this.debugState.helpers.push(cameraHelper)
  }

  private removeHelpers(): void {
    this.debugState.helpers.forEach(helper => {
      this.scene.remove(helper)
    })
    this.debugState.helpers = []
  }

  private trackDeferredStartupTask(task: Promise<void>): void {
    this.deferredStartupTask = task
    void task.then(() => {
      console.log('✅ Deferred world startup tasks completed')
    }).catch((error) => {
      console.warn('⚠️ Deferred world startup tasks failed:', error)
    })
  }

  private async createContent(onProgress?: (text: string) => void): Promise<void> {
    const progress = (msg: string) => { if (onProgress) onProgress(msg) }

    progress('Creating lighting...')
    this.addLighting()
    this.createSkySystem()
    this.localLights = new LocalLightSystem(this.scene)
    this.godRays = new GodRaySystem({
      light: this.keyLight,
      direction: this.sun,
      intensity: () => this.sunShaderIntensity,
    })
    this.retroPostProcessing?.setGodRays(this.godRays)

    progress('Building ocean...')
    await this.createOceanSystem()
    
    // Create land system first (provides shared lighting uniforms)
    progress('Building terrain...')
    await this.createLandSystem()
    
    // Connect collision system to land system
    if (this.landSystem) {
      this.landSystem.setCollisionSystem(this.collisionSystem)
      
      // Link land system to camera manager for spotlight updates
      this.cameraManager.setLandSystem(this.landSystem)
    }

    // Initialize ObjectLoader (needed before loadLevelModel)
    ObjectLoader.initialize(this.scene, this.objectManager, this.animationSystem, this.landSystem?.getLandUniforms(), this.collisionSystem)

    // Load level_01.glb — replaces old land primitives + grid_01 + landscape_island
    // Collision meshes are baked into a HeightmapCollider inside loadLevelModel()
    // for O(1) ground queries instead of per-frame raycasting.
    progress('Loading level model...')
    const { levelRoot, collisionMeshes, visibleMeshes, waterMeshes, colliderWorld } = await ObjectLoader.loadLevelModel()
    this.localLights?.loadFromLevel(levelRoot)
    this.levelRoot = levelRoot

    // Swimmable water: the open ocean plus any River/Water/Lake meshes in the level
    this.waterSystem.register({
      id: 'ocean',
      kind: 'ocean',
      surfaceY: OCEAN_LEVEL,
      waveFn: (x, z) => this.oceanLODSystem?.getWaveOffset(x, z) ?? 0,
    })
    this.waterSystem.registerMeshes(waterMeshes, 'river')
    this.playerController.setWaterSystem(this.waterSystem)
    // Register visible + collision meshes with camera so it doesn't clip through them
    const allLevelMeshes = [...visibleMeshes, ...collisionMeshes]
    if (allLevelMeshes.length > 0) {
      this.cameraManager.setCollisionMeshes(allLevelMeshes)
      console.log(`📷 Registered ${allLevelMeshes.length} level meshes for camera collision`)
    }

    // Wind sway for trees carrying _sway data (before DistanceLOD snapshots materials)
    this.treeSway = new TreeSwaySystem(this.oceanLODSystem?.getWindDirectionUniform())
    const swaying = this.treeSway.registerLevel(visibleMeshes)
    if (swaying) console.log(`🌳 Tree sway enabled on ${swaying} meshes`)

    // Register visible level meshes with distance LOD system
    for (const mesh of visibleMeshes) {
      this.distanceLOD.registerLevelMesh(mesh)
    }

    // Build climbable platform structure and wire ClimbSystem to player
    progress('Building climb platforms...')
    await this.buildClimbPlatforms()
    if (this.climbSystem) {
      // Typed proxies tagged 'climbable' (walls, rocks…) become ledge volumes
      if (colliderWorld) {
        const box = new THREE.Box3()
        let n = 0
        for (const el of colliderWorld.elements) {
          if (!el.tags.has('climbable')) continue
          box.setFromObject(el.object3d)
          this.climbSystem.addBox(`env:${el.id}`, box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()))
          n++
        }
        if (n) console.log(`🧗 Registered ${n} climbable colliders`)
      }
      this.playerController.setClimbSystem(this.climbSystem)
    }

    // Set up camera switching controls
    this.setupCameraSwitching()
    
    // Load all objects using the unified ObjectLoader system
    progress('Loading scene objects...')
    await ObjectLoader.loadDefaultScene({
      deferBackgroundModels: true,
      onDeferredTask: (task) => {
        this.trackDeferredStartupTask(task)
      }
    })
    
    // CRITICAL FIX: Load saved positions AFTER objects are created
    // This ensures saved positions override default positions from JSON config
    this.objectManager.loadPersistentStates()
    
    // Also register loaded object meshes for camera collision (buildings, props, etc.)
    const allObjects = this.objectManager.getAllObjects()
    const objectMeshes = allObjects
      .filter(obj => obj.type === 'model' || obj.type === 'custom')
      .map(obj => obj.mesh as THREE.Object3D)
    if (objectMeshes.length > 0) {
      this.cameraManager.addCollisionMeshes(objectMeshes)
    }

    // Log loaded positions for debugging
    const tslObjects = allObjects.filter(obj => obj.type === 'tsl' || obj.id.includes('tsl'))
    if (tslObjects.length > 0) {
      console.log(`📦 Loaded ${tslObjects.length} TSL objects with positions:`)
      tslObjects.forEach(obj => {
        const pos = obj.persistentState.position
        console.log(`  ${obj.id}: (${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`)
      })
    }
    
    // Load saved camera state
    const cameraLoaded = this.objectManager.loadCameraState()
    if (cameraLoaded) {
      // console.log('📷 Camera state restored from previous session')
    } else {
      // console.log('📷 No saved camera state found, using default position')
    }
    
    // Initialize parameter integration after all systems are created
    progress('Configuring systems...')
    this.parameterIntegration = new ParameterIntegration(this.parameterManager, {
      oceanSystem: this.oceanLODSystem,
      landSystem: this.landSystem,
      skySystem: this.sky,
      lightingSystem: this.createLightingFacade(), // lighting category (docs/LIGHTING.md)
      cameraManager: this.cameraManager,
      playerController: this.playerController,
      treeSwaySystem: this.treeSway,
      footIKSystem: this.footIK,
    })
    
    // Update all systems with current parameter values
    this.parameterIntegration.updateAllSystems()
    
    // Load state "1" as default, or create it if it doesn't exist
    const savedStates = this.parameterManager.getSavedStateNames()
    if (savedStates.includes('1')) {
      // Load state "1" as default
      const loaded = this.parameterManager.loadState('1')
      if (loaded) {
        // Update all systems with loaded parameters
        this.parameterIntegration.updateAllSystems()
        logger.info(LogModule.SYSTEM, 'Load state "1" applied as default startup state')
      } else {
        logger.warn(LogModule.SYSTEM, 'Failed to load state "1", using current parameters')
      }
    } else {
      // Create state "1" with current parameters as the new default
      this.parameterManager.saveState('1')
      logger.info(LogModule.SYSTEM, 'Created state "1" as default startup state with current parameters')
    }
    
    // AUTHORITATIVE speed sync — runs AFTER all localStorage / state loads.
    // Uses setParameter() so ParameterManager, localStorage, AND PlayerController
    // all agree on the canonical values from PLAYER_DEFAULTS.
    this.parameterManager.setParameter('player', 'walkSpeed', PLAYER_DEFAULTS.walkSpeed, 'startup_override')
    this.parameterManager.setParameter('player', 'runSpeed', PLAYER_DEFAULTS.runSpeed, 'startup_override')
    this.playerController.updateConfig({ walkSpeed: PLAYER_DEFAULTS.walkSpeed, runSpeed: PLAYER_DEFAULTS.runSpeed })
    
    // Also save an 'initial' state for reference if no saved states exist
    if (savedStates.length === 0) {
      this.parameterManager.saveState('initial')
      logger.info(LogModule.SYSTEM, 'Initial parameters also saved as "initial" state for reference')
    }
    
    // console.log('🔄 All objects created via ObjectLoader, positions loaded via ObjectManager')
    // console.log('🎯 Unified object system ready! Use help() in console for available commands')
    // console.log('📷 Camera Controls: C = Switch between System/Player cameras')
  }

  /**
   * Set up camera switching functionality
   */
  private setupCameraSwitching(): void {
    // Force and keep gameplay in third-person mode only.
    this.cameraManager.switchCamera('thirdperson', true)
    this.playerController.setDebugVisible(false)
    
    // Set initial debug visibility for player
    if (this.debugState.active) {
      this.playerController.setDebugVisible(true)
    }

    // Create mobile touch action buttons (camera / jump / start)
    this.createMobileActionButtons()
    
    // console.log('📷 Camera controls: C = Switch camera | V = Cycle 3rd person views')
  }

  /**
  * Create mobile touch action buttons:
  * - A (lower-right): confirm / contextual action
  * - B (right-middle): engage / attack
  * - Start (bottom-center): toggle pause menu
   */
  private createMobileActionButtons(): void {
    // Only show on touch devices
    if (!('ontouchstart' in window)) return

    const staleEscapeBtn = document.getElementById('mobile-escape-btn')
    if (staleEscapeBtn) staleEscapeBtn.remove()
    this.mobileButtons.escape = null

    const touchControlScale = 0.85
    const scaleSize = (value: number): number => Math.max(1, Math.round(value * touchControlScale))

    const createButton = (id: string, text: string, style: string): HTMLButtonElement => {
      const existing = document.getElementById(id)
      if (existing) existing.remove()

      const btn = document.createElement('button')
      btn.id = id
      btn.textContent = text
      btn.style.cssText = `
        position: fixed;
        width: ${scaleSize(56)}px;
        height: ${scaleSize(56)}px;
        border-radius: 50%;
        border: 2px solid rgba(255,255,255,0.5);
        background: rgba(0,0,0,0.45);
        color: white;
        font-size: ${scaleSize(22)}px;
        z-index: 12000;
        pointer-events: auto;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        user-select: none;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.15s;
        ${style}
      `
      document.body.appendChild(btn)
      return btn
    }

    const consumeEvent = (e: Event): void => {
      e.preventDefault()
      e.stopPropagation()
    }

    const bindPress = (btn: HTMLButtonElement, onPress: () => void, onRelease?: () => void): void => {
      let lastPressTime = 0
      const guardWindowMs = 120

      const tryPress = (e: Event) => {
        consumeEvent(e)
        const now = performance.now()
        if (now - lastPressTime < guardWindowMs) return
        lastPressTime = now
        onPress()
      }

      btn.addEventListener('pointerdown', tryPress, { passive: false })
      btn.addEventListener('touchstart', tryPress, { passive: false })
      btn.addEventListener('click', tryPress, { passive: false })

      if (onRelease) {
        const release = (e: Event) => {
          consumeEvent(e)
          onRelease()
        }
        btn.addEventListener('pointerup', release, { passive: false })
        btn.addEventListener('touchend', release, { passive: false })
        btn.addEventListener('touchcancel', release, { passive: false })
        btn.addEventListener('pointercancel', release, { passive: false })
      }
    }

    // Confirm button A (lower-right)
    const jumpBtn = createButton(
      'mobile-jump-btn',
      'A',
      `right: ${scaleSize(20)}px; bottom: ${scaleSize(20)}px;`
    )
    const setJumpPressed = (pressed: boolean): void => {
      this.playerController.setVirtualJumpPressed(pressed)
      jumpBtn.style.background = pressed ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.45)'
    }
    bindPress(jumpBtn, () => {
      setJumpPressed(true)
    }, () => {
      setJumpPressed(false)
    })
    this.mobileButtons.confirm = jumpBtn

    // Engage / attack button B (right-middle)
    const rangedBtn = createButton(
      'mobile-ranged-btn',
      'B',
      `right: ${scaleSize(20)}px; bottom: ${scaleSize(92)}px;`
    )
    const setAttackPressed = (pressed: boolean): void => {
      this.playerController.setVirtualAttackPressed(pressed)
      rangedBtn.style.background = pressed ? 'rgba(255,143,107,0.45)' : 'rgba(0,0,0,0.45)'
      rangedBtn.style.borderColor = pressed ? 'rgba(255,143,107,0.95)' : 'rgba(255,255,255,0.5)'
    }
    bindPress(rangedBtn, () => {
      setAttackPressed(true)
    }, () => {
      setAttackPressed(false)
    })
    this.mobileButtons.attack = rangedBtn

    // IC logo button (upper-left) for pause toggle
    const existingStart = document.getElementById('mobile-start-btn')
    if (existingStart) existingStart.remove()
    const startBtn = document.createElement('button')
    startBtn.id = 'mobile-start-btn'
    startBtn.textContent = 'IC'
    startBtn.style.cssText = `
      position: fixed;
      top: 16px;
      left: 16px;
      background: transparent;
      border: none;
      outline: none;
      color: rgba(255,255,255,0.5);
      font-family: 'Storm Gust', serif;
      font-size: 36px;
      letter-spacing: 2px;
      z-index: 12000;
      pointer-events: auto;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
      cursor: pointer;
      padding: 0;
      line-height: 1;
      text-shadow:
        1px 1px 2px rgba(0,0,0,0.9),
        -1px -1px 2px rgba(255,255,255,0.85);
    `
    document.body.appendChild(startBtn)
    bindPress(startBtn, () => {
      startBtn.style.opacity = '0.8'
      this.togglePause()
    }, () => {
      startBtn.style.opacity = '1'
    })
    this.mobileButtons.start = startBtn

    // System Menu button ≡ (upper-right) — tap again to close
    const existingMenuBtn = document.getElementById('mobile-menu-btn')
    if (existingMenuBtn) existingMenuBtn.remove()
    const menuBtn = document.createElement('button')
    menuBtn.id = 'mobile-menu-btn'
    menuBtn.textContent = '≡'
    menuBtn.style.cssText = `
      position: fixed;
      top: ${scaleSize(14)}px;
      right: ${scaleSize(14)}px;
      width: ${scaleSize(40)}px;
      height: ${scaleSize(40)}px;
      border-radius: 6px;
      border: 1px solid rgba(255,255,255,0.25);
      background: rgba(0,0,0,0.35);
      color: rgba(255,255,255,0.7);
      font-size: ${scaleSize(20)}px;
      z-index: 12000;
      pointer-events: auto;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      line-height: 1;
    `
    document.body.appendChild(menuBtn)
    bindPress(menuBtn, () => {
      menuBtn.style.background = 'rgba(180,170,255,0.2)'
      this.toggleSystemMenu('touch')
    }, () => {
      menuBtn.style.background = 'rgba(0,0,0,0.35)'
    })
    this.mobileButtons.menu = menuBtn

    // Quick Menu button ⚡ (upper-right, below menu) — Items + Abilities ring; tap again to close (field only)
    const existingInvBtn = document.getElementById('mobile-inventory-btn')
    if (existingInvBtn) existingInvBtn.remove()
    const invBtn = document.createElement('button')
    invBtn.id = 'mobile-inventory-btn'
    invBtn.textContent = '⚡'
    invBtn.title = 'Quick Menu'
    invBtn.style.cssText = `
      position: fixed;
      top: ${scaleSize(60)}px;
      right: ${scaleSize(14)}px;
      width: ${scaleSize(40)}px;
      height: ${scaleSize(40)}px;
      border-radius: 6px;
      border: 1px solid rgba(255,255,255,0.25);
      background: rgba(0,0,0,0.35);
      color: rgba(255,255,255,0.7);
      font-size: ${scaleSize(18)}px;
      z-index: 12000;
      pointer-events: auto;
      touch-action: manipulation;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      line-height: 1;
    `
    document.body.appendChild(invBtn)
    bindPress(invBtn, () => {
      invBtn.style.background = 'rgba(255,216,102,0.2)'
      this.toggleQuickMenu('touch')
    }, () => {
      invBtn.style.background = 'rgba(0,0,0,0.35)'
    })
    this.mobileButtons.quick = invBtn

    this.refreshMobileControlState()
  }

  /**
   * Show a temporary message on screen
   */
  private showTemporaryMessage(message: string, duration: number = 3000): void {
    // Remove any existing message
    const existingMessage = document.getElementById('temp-message')
    if (existingMessage) {
      existingMessage.remove()
    }
    
    // Create new message element
    const messageElement = document.createElement('div')
    messageElement.id = 'temp-message'
    messageElement.style.cssText = `
      position: fixed;
      top: calc(64px + env(safe-area-inset-top));
      left: 50%;
      transform: translateX(-50%);
      background: rgba(0, 0, 0, 0.8);
      color: white;
      padding: 12px 20px;
      border-radius: 8px;
      font-family: Arial, sans-serif;
      font-size: 14px;
      z-index: 1000;
      pointer-events: none;
      transition: opacity 0.3s ease;
    `
    messageElement.textContent = message
    
    document.body.appendChild(messageElement)
    
    // Remove after duration
    setTimeout(() => {
      if (messageElement.parentNode) {
        messageElement.style.opacity = '0'
        setTimeout(() => {
          if (messageElement.parentNode) {
            messageElement.remove()
          }
        }, 300)
      }
    }, duration)
  }

  /** Reads live HP/level/EXP from BattleSystem for the Menu Event VITALS card. */
  private getMenuStats(): Partial<PlayerMenuStats> {
    return {
      hp: this.battleSystem?.getPlayerHP(),
      maxHp: this.battleSystem?.getMaxPlayerHP(),
      level: this.battleSystem?.getPlayerLevel(),
      exp: this.battleSystem?.getExperience(),
      maxExp: this.battleSystem?.getExpForNextLevel(),
    }
  }

  /**
   * Toggle the game pause state
   */
  private togglePause(): void {
    if (!this.gameplayInputEnabled) {
      return
    }

    const now = performance.now()
    if (now - this.lastPauseToggleTime < this.pauseToggleCooldownMs) {
      return
    }
    this.lastPauseToggleTime = now

    if (this.pauseOverlay.isVisible()) {
      // If pause overlay is visible, hide it and resume
      this.pauseOverlay.hide()
      this.pauseManager.setPaused(false)
      this.soundSystem.resumeAreaMusic(1.5)
      this.soundSystem.playUISfx('confirm')
    } else {
      // Show pause overlay and pause the game
      this.pauseOverlay.setInputMode(this.activeInputMode)
      this.pauseOverlay.show()
      this.pauseManager.setPaused(true)
      this.soundSystem.pauseAreaMusic(0.5)
      this.soundSystem.playUISfx('cancel')
    }
  }

  public setGameplayInputEnabled(enabled: boolean): void {
    this.gameplayInputEnabled = enabled

    if (!enabled) {
      // Ensure loading transitions cannot leave the game paused.
      if (this.pauseOverlay.isVisible()) {
        this.pauseOverlay.hide()
      }
      this.pauseManager.setPaused(false)
    } else {
      // Gameplay is now live — start the current area's background music.
      this.soundSystem.setArea('outdoors_beach')
      // Decode the current moon's battle loop up front so the first fight starts with music.
      void this.soundSystem.preloadBattleTheme(this.moonCycle.getPhase())
    }
  }

  // ============================================================================
  // DOMINANT LIGHT SELECTION — picks 1-2 strongest lights for character shader
  // Runs per-frame; pushes results into all player ShaderMaterial uniforms.
  // ============================================================================

  /** Reusable scratch vectors to avoid per-frame allocations */
  private _lightScratchDir = new THREE.Vector3()
  private _lightingFrameSkip = 0
  /** Cached references to scene lights — rebuilt when scene changes */
  private _cachedSceneLights: THREE.Light[] | null = null
  private _cachedSceneLightsFrame = -1
  /** Cached player shader materials — rebuilt when player mesh changes */
  private _cachedPlayerShaderMats: THREE.ShaderMaterial[] | null = null

  private updateCharacterLighting(): void {
    // Only recompute dominant lights every 4 frames — lights don't change fast
    if (++this._lightingFrameSkip < 4) return
    this._lightingFrameSkip = 0

    const playerMesh = this.playerController.getMesh()
    if (!playerMesh) return

    const playerPos = playerMesh.position

    // ---- Collect scene lights (cache for 60 frames) ----
    if (!this._cachedSceneLights || (this.frameCount - this._cachedSceneLightsFrame) > 60) {
      this._cachedSceneLights = []
      this.scene.traverse((obj: THREE.Object3D) => {
        if (obj === this.ambientLight) return
        // Pooled lanterns reach characters through the shader's local-light term
        if (obj.userData?.icLocalPool) return
        if (obj instanceof THREE.DirectionalLight || obj instanceof THREE.PointLight || obj instanceof THREE.SpotLight) {
          this._cachedSceneLights!.push(obj)
        }
      })
      this._cachedSceneLightsFrame = this.frameCount
    }

    // ---- Cache player shader materials ----
    if (!this._cachedPlayerShaderMats) {
      this._cachedPlayerShaderMats = []
      playerMesh.traverse((child: THREE.Object3D) => {
        const m = (child as THREE.Mesh).material as THREE.ShaderMaterial | undefined
        if (m?.isShaderMaterial) {
          this._cachedPlayerShaderMats!.push(m)
        }
      })
    }

    // ---- Score candidate lights ----
    interface LightCandidate {
      dir: THREE.Vector3
      color: THREE.Color
      influence: number
      isSun?: boolean
    }
    const candidates: LightCandidate[] = []

    for (const obj of this._cachedSceneLights) {
      if (!obj.visible) continue

      if (obj instanceof THREE.DirectionalLight) {
        const dir = this._lightScratchDir
          .copy(obj.position)
          .sub(obj.target.position)
          .normalize()
        candidates.push({
          dir: dir.clone(),
          color: obj.color,
          // Character shader works in shader-scale units (three.js lights are ×π)
          influence: obj === this.keyLight ? this.sunShaderIntensity : obj.intensity / Math.PI,
          isSun: obj === this.keyLight,
        })
      } else if (obj instanceof THREE.PointLight) {
        const dir = this._lightScratchDir.copy(obj.position).sub(playerPos)
        const dist = dir.length()
        if (dist < 0.01) continue
        dir.normalize()
        const attenuation = 1.0 / (1.0 + dist * dist * 0.01)
        candidates.push({
          dir: dir.clone(),
          color: obj.color,
          influence: obj.intensity * attenuation
        })
      } else if (obj instanceof THREE.SpotLight) {
        const dir = this._lightScratchDir.copy(obj.position).sub(playerPos)
        const dist = dir.length()
        if (dist < 0.01) continue
        dir.normalize()
        const attenuation = 1.0 / (1.0 + dist * dist * 0.01)
        candidates.push({
          dir: dir.clone(),
          color: obj.color,
          influence: obj.intensity * attenuation * 0.5
        })
      }
    }

    candidates.sort((a, b) => b.influence - a.influence)

    // ---- Push top 1-2 lights into cached character shader uniforms ----
    const setAll = (name: string, value: any) => {
      for (const m of this._cachedPlayerShaderMats!) {
        if (m.uniforms[name]) {
          const u = m.uniforms[name]
          if (value instanceof THREE.Vector3)      (u.value as THREE.Vector3).copy(value)
          else if (value instanceof THREE.Color)   (u.value as THREE.Color).copy(value)
          else                                      u.value = value
        }
      }
    }

    // Primary dominant light
    if (candidates.length >= 1) {
      const c = candidates[0]
      setAll('uLightDir',       c.dir)
      setAll('uLightColor',     c.color)
      setAll('uLightIntensity', c.influence)
      setAll('uLightIsSun',     c.isSun ? 1.0 : 0.0)
    }

    // Secondary light (or zero-out)
    if (candidates.length >= 2) {
      const c = candidates[1]
      setAll('uLight2Dir',       c.dir)
      setAll('uLight2Color',     c.color)
      setAll('uLight2Intensity', c.influence)
    } else {
      setAll('uLight2Intensity', 0.0)
    }
  }

  private addLighting(): void {
    // Small flat floor; the hemisphere light carries the sky / bounce ambient
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.04 * this.lightingConfig.standardLightScale)
    this.scene.add(this.ambientLight)

    this.hemiLight = new THREE.HemisphereLight(0x8899aa, 0x332b22, this.lightingConfig.standardLightScale)
    this.scene.add(this.hemiLight)

    // Sun. Position / target follow the player (updateShadowFollow) so the
    // shadow map stays tight around the action: crisp shadows, and the
    // god-ray pass reads the same map.
    this.keyLight = new THREE.DirectionalLight(0xffffff, 0.5)
    this.keyLight.position.set(30, 40, 20)
    this.keyLight.castShadow = this.rendererConfig.shadows
    const keyLight = this.keyLight
    if (keyLight.castShadow) {
      keyLight.shadow.mapSize.set(1024, 1024)
      const ext = this.lightingConfig.shadowExtent
      keyLight.shadow.camera.left = -ext
      keyLight.shadow.camera.right = ext
      keyLight.shadow.camera.top = ext
      keyLight.shadow.camera.bottom = -ext
      keyLight.shadow.camera.near = 1
      keyLight.shadow.camera.far = this.lightingConfig.shadowDistance + 180
      keyLight.shadow.camera.updateProjectionMatrix()
      keyLight.shadow.radius = 0
      keyLight.shadow.bias = -0.0005
      keyLight.shadow.normalBias = 0.03
    }
    this.scene.add(keyLight)
    this.scene.add(keyLight.target)

    // Legacy fill light: kept for the debug GUI but off (the hemisphere replaces it)
    this.fillLight = new THREE.DirectionalLight(0xffffff, 0.15)
    this.fillLight.position.set(-20, 20, -15)
    this.fillLight.castShadow = false
    this.fillLight.visible = false
    this.scene.add(this.fillLight)
  }

  /** Setters for the ParameterManager 'lighting' category (ParameterIntegration). */
  private createLightingFacade() {
    return {
      setExposure: (v: number) => this.retroPostProcessing?.setExposure(v),
      setToneMapping: (on: boolean) => {
        this.retroPostProcessing?.setToneMapping(on)
        this.retroPostProcessing?.setOutputSRGB(on)
      },
      setAmbientStrength: (v: number) => this.setAmbientStrength(v),
      setStandardLightScale: (v: number) => {
        this.setStandardLightScale(v)
        if (this.localLights) this.localLights.standardLightScale = v
      },
      setShadowExtent: (v: number) => this.setShadowExtent(v),
      setShadowBias: (v: number) => { if (this.keyLight) this.keyLight.shadow.bias = v },
      setGodRayEnabled: (on: boolean) => {
        this.godRayUserEnabled = on
        if (this.godRays) this.godRays.settings.enabled = on && (this.adaptiveQualitySettings?.godRaySteps ?? 1) > 0
      },
      setGodRay: (key: 'density' | 'enclosureBoost' | 'maxDistance' | 'steps' | 'anisotropy' | 'strength', v: number) => {
        if (this.godRays) this.godRays.settings[key] = v
      },
      setLanternStrength: (v: number) => { if (this.localLights) this.localLights.strength = v },
    }
  }

  /** Shadow extent (half-size of the sun shadow frustum, m). */
  public setShadowExtent(ext: number): void {
    this.lightingConfig.shadowExtent = ext
    const cam = this.keyLight?.shadow.camera
    if (!cam) return
    cam.left = -ext; cam.right = ext; cam.top = ext; cam.bottom = -ext
    cam.updateProjectionMatrix()
  }

  /**
   * Keep the sun's shadow frustum centred on the player, snapped to whole
   * shadow texels in light space so shadows don't shimmer while moving.
   */
  private updateShadowFollow(): void {
    const kl = this.keyLight
    const mesh = this.playerController?.getMesh()
    if (!kl || !mesh) return
    const dir = this.sun
    if (dir.lengthSq() < 1e-6) return
    const right = this._shadowRight.set(0, 1, 0).cross(dir)
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0)
    right.normalize()
    const up = this._shadowUp.copy(dir).cross(right).normalize()
    const p = mesh.position
    const texel = (2 * this.lightingConfig.shadowExtent) / Math.max(1, kl.shadow.mapSize.x)
    const a = Math.round(p.dot(right) / texel) * texel
    const b = Math.round(p.dot(up) / texel) * texel
    const c = p.dot(dir)
    const t = this._shadowTarget.copy(right).multiplyScalar(a).addScaledVector(up, b).addScaledVector(dir, c)
    kl.target.position.copy(t)
    kl.position.copy(t).addScaledVector(dir, this.lightingConfig.shadowDistance)
    kl.target.updateMatrixWorld()
    // Nothing to shadow at night: skip the shadow pass (no recompile, unlike castShadow)
    kl.shadow.autoUpdate = this.sunShaderIntensity > 0.001
    // Fade sun shadows out as the sun sets; once the map is frozen they must not
    // be sampled (the night spotlight would otherwise reveal stale day shadows)
    SCENE_LIGHT_UNIFORMS.uSunShadowOff.value = 1 - THREE.MathUtils.clamp(this.sunShaderIntensity / 0.15, 0, 1)
  }

  private createSkySystem(): void {
    // Create the sky dome using Three.js Sky addon
    this.sky = new Sky()
    this.sky.scale.setScalar(450000) // Large scale for sky dome
    this.scene.add(this.sky)

    // Configure sky uniforms with Preetham atmospheric scattering model
    const skyUniforms = this.sky.material.uniforms
    skyUniforms['turbidity'].value = this.skyConfig.turbidity
    skyUniforms['rayleigh'].value = this.skyConfig.rayleigh
    skyUniforms['mieCoefficient'].value = this.skyConfig.mieCoefficient
    skyUniforms['mieDirectionalG'].value = this.skyConfig.mieDirectionalG

    // Update sun position
    this.updateSunPosition()

    // Set renderer exposure for proper HDR tone mapping
    this.renderer.toneMappingExposure = this.skyConfig.exposure

    // Enable tone mapping for realistic sky rendering
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping

    // console.log('🌅 Sky system initialized')
  }

  private updateSunPosition(): void {
    const phi = THREE.MathUtils.degToRad(90 - this.skyConfig.elevation)
    const theta = THREE.MathUtils.degToRad(this.skyConfig.azimuth)

    this.sun.setFromSphericalCoords(1, phi, theta)

    if (this.sky) {
      const skyUniforms = this.sky.material.uniforms
      skyUniforms['sunPosition'].value.copy(this.sun)
    }

    const directionalLight = this.keyLight
    if (directionalLight) {
      // Shader-scale intensity (custom shaders); three.js lights get it × π
      const sunElevation = this.skyConfig.elevation
      const intensity = Math.max(0.0, Math.sin(THREE.MathUtils.degToRad(sunElevation)) * 1.25)
      this.sunShaderIntensity = intensity
      directionalLight.intensity = intensity * this.lightingConfig.standardLightScale

      // Adjust light color based on time of day (sunset/sunrise colors)
      const sunsetColor = new THREE.Color(1, 0.4, 0.1)
      const dayColor = new THREE.Color(1, 1, 0.9)
      const nightColor = new THREE.Color(0.2, 0.3, 0.6)
      let finalColor: THREE.Color
      if (sunElevation < -10) {
        finalColor = nightColor.clone()
      } else if (sunElevation < 10) {
        finalColor = new THREE.Color().lerpColors(nightColor, sunsetColor, (sunElevation + 10) / 20)
      } else {
        finalColor = new THREE.Color().lerpColors(sunsetColor, dayColor, Math.min(1, (sunElevation - 10) / 30))
      }
      directionalLight.color.copy(finalColor)

      // NPC characters: the sun is their primary light
      CHAR_SUN_UNIFORMS.uLightDir.value.copy(this.sun).normalize()
      CHAR_SUN_UNIFORMS.uLightColor.value.copy(finalColor)
      CHAR_SUN_UNIFORMS.uLightIntensity.value = Math.max(intensity, 0.15)

      // Sky / ground ambient (hemisphere) — shared by built-in and custom shaders
      this.updateAmbient(sunElevation, finalColor)

      // nightFactor: 0 at bright day, 1 at night (player spotlight, lanterns)
      const nightFactor = 1.0 - THREE.MathUtils.smoothstep(sunElevation, -2, 18)
      this.nightFactor = nightFactor
      this.cameraManager.setPlayerSpotlightNightFactor(nightFactor)
      this.localLights?.setNightFactor(nightFactor)

      // Update ocean shader uniforms to match sun position, color, and intensity
      if (this.oceanLODSystem) {
        this.oceanLODSystem.setSunDirection(this.sun)
        this.oceanLODSystem.setSunColor(finalColor)
        this.oceanLODSystem.setSunIntensity(intensity)
      }

      // Update land shader uniforms to match sun position, color, and intensity
      if (this.landSystem) {
        this.landSystem.setSunDirection(this.sun)
        this.landSystem.setSunColor(finalColor)
        this.landSystem.setSunIntensity(intensity)
      }
    }
  }

  private readonly _ambSky = new THREE.Color()
  private readonly _aerialDay = new THREE.Color()
  private readonly _ambGround = new THREE.Color()

  /**
   * Hemisphere ambient from the time of day: blue-grey sky and warm ground
   * bounce by day, tinted at sunset, deep blue at night. Drives the
   * HemisphereLight (built-in materials, ×π), the custom shaders' uSkyAmbient /
   * uGroundAmbient, and the scene fog colour (distance haze matches the sky).
   */
  private updateAmbient(sunElevation: number, sunColor: THREE.Color): void {
    const day = THREE.MathUtils.smoothstep(sunElevation, -6, 20)
    const dusk = 1 - Math.abs(THREE.MathUtils.clamp(sunElevation / 12, -1, 1)) // 1 at the horizon
    const k = this.lightingConfig.ambientStrength
    const sky = this._ambSky.setRGB(0.05, 0.07, 0.14).lerp(new THREE.Color(0.26, 0.30, 0.36), day)
    sky.lerp(sunColor, 0.25 * dusk * day).multiplyScalar(k)
    const ground = this._ambGround.setRGB(0.02, 0.02, 0.035).lerp(new THREE.Color(0.15, 0.13, 0.10), day).multiplyScalar(k)
    SCENE_LIGHT_UNIFORMS.uSkyAmbient.value.copy(sky)
    SCENE_LIGHT_UNIFORMS.uGroundAmbient.value.copy(ground)
    if (this.hemiLight) {
      this.hemiLight.color.copy(sky)
      this.hemiLight.groundColor.copy(ground)
      this.hemiLight.intensity = this.lightingConfig.standardLightScale
    }
    // Aerial perspective: distance flattens toward a NEUTRAL grey (dark at night),
    // never toward white / sky blue. Shared by custom shaders (uAerialColor) and
    // built-in materials (scene.fog + installAerialFogChunk).
    const aerial = SCENE_LIGHT_UNIFORMS.uAerialColor.value
    aerial.setRGB(0.03, 0.035, 0.05).lerp(this._aerialDay.setRGB(0.32, 0.33, 0.35), day)
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(aerial)
      this.scene.fog.near = SCENE_LIGHT_UNIFORMS.uAerialParams.value.x
      this.scene.fog.far = SCENE_LIGHT_UNIFORMS.uAerialParams.value.y
    }
  }

  public setAmbientStrength(k: number): void {
    this.lightingConfig.ambientStrength = k
    this.updateSunPosition()
  }

  public setStandardLightScale(k: number): void {
    this.lightingConfig.standardLightScale = k
    this.updateSunPosition()
  }

  // UNUSED: Method for updating sky uniforms - kept for future use
  // private updateSkyUniforms(): void {
  //   if (!this.sky) return
  //   
  //   const skyUniforms = this.sky.material.uniforms
  //   skyUniforms['turbidity'].value = this.skyConfig.turbidity
  //   skyUniforms['rayleigh'].value = this.skyConfig.rayleigh
  //   skyUniforms['mieCoefficient'].value = this.skyConfig.mieCoefficient
  //   skyUniforms['mieDirectionalG'].value = this.skyConfig.mieDirectionalG
  // }

  private async createOceanSystem(): Promise<void> {
    try {
      // Load ocean shaders
      const { vertex: oceanVertexShader, fragment: oceanFragmentShader } = await ShaderLoader.loadShaderPair({
        vertexPath: 'src/shaders/ocean-vertex.glsl',
        fragmentPath: 'src/shaders/ocean-fragment.glsl'
      })

      // Initialize Ocean LOD System
      this.oceanLODSystem = new OceanLODSystem(this.camera, this.scene)
      
      // Create LOD levels with loaded shaders
      await this.oceanLODSystem.createLODLevels({
        vertex: oceanVertexShader,
        fragment: oceanFragmentShader
      })

      // console.log('🌊 Ocean system initialized')

    } catch (error) {
      // console.error('❌ Failed to create ocean system:', error)
      
      // Fallback: create a simple water plane
      const geometry = new THREE.PlaneGeometry(200, 200, 64, 64)
      geometry.rotateX(-Math.PI / 2)
      
      const material = new THREE.MeshStandardMaterial({
        color: 0x006994,
        transparent: true,
        opacity: 0.8,
        roughness: 0.1,
        metalness: 0.1
      })
      
      const waterMesh = new THREE.Mesh(geometry, material)
      waterMesh.position.set(0, OCEAN_LEVEL, 0)
      waterMesh.userData = { id: 'fallback-water', type: 'water' }
      this.scene.add(waterMesh)
      
              // console.log('🌊 Fallback water created')
    }
  }

  private async createLandSystem(): Promise<void> {
    try {
      // Initialize Land System (provides shared uniforms for lighting)
      this.landSystem = new LandSystem(this.scene)

      // Land primitives removed — terrain now comes from level_01.glb
      // Uniforms are still used by climb platforms and level model shaders.

    } catch (error) {
      // console.error('❌ Failed to create land system:', error)
    }
  }

  // Object creation methods moved to ObjectLoader system

  // Legacy animation creation moved to ObjectLoader system

  // ============================================================================
  // CLIMBABLE PLATFORM STRUCTURE
  // ============================================================================

  /**
   * Build a staircase + platform cluster near (33.1, 0.9, -33.6).
   *
   * Two cube sizes mirror the player's proportions:
   *   SMALL (SH = 0.9 m) — top surface at waist height
   *   LARGE (LH = 1.8 m) — top surface at head height
   *
   * Every cube is:
   *   • Rendered with the land-vertex / land-fragment shader (same visual as terrain)
   *   • Registered as a land-mesh so the collision system can stand the player on top
   *   • Registered with ClimbSystem so the L key can trigger a vault / ledge-grab
   */
  private async buildClimbPlatforms(): Promise<void> {
    const landUniforms = this.landSystem?.getLandUniforms()

    // ── Minimal shaders built from the common lighting chunks ─────────────────
    // Vertex: declares shadow varyings + passes worldPosition/normal to fragment.
    const vertexShader =
      LIGHTING_VERTEX_CHUNK + `
#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    varying vec4 vDirectionalShadowCoord[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    varying vec4 vSpotLightShadowCoord[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif

varying vec3 vNormal;
varying vec3 vWorldPosition;

void main() {
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vWorldPosition = worldPos.xyz;
  vNormal = normalize(mat3(modelMatrix) * normal);

  #ifdef USE_SHADOWMAP
    #if NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * worldPos;
    #endif
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      vSpotLightShadowCoord[0] = spotLightMatrix[0] * worldPos;
    #endif
  #endif

  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

    // Fragment: shadow varyings BEFORE the chunk (required), then applyLighting().
    const fragmentShader =
      `#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    varying vec4 vDirectionalShadowCoord[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    varying vec4 vSpotLightShadowCoord[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif
` + LIGHTING_FRAGMENT_CHUNK + `

uniform vec3 uBaseColor;
varying vec3 vNormal;
varying vec3 vWorldPosition;

void main() {
  float shadow = calculateShadows();
  vec3 col = applyLighting(uBaseColor, vNormal, vWorldPosition, vWorldPosition, shadow);
  gl_FragColor = vec4(col, 1.0);
}`

    this.climbSystem = new ClimbSystem()

    // ── Dimensions ────────────────────────────────────────────────────────────
    const B  = 0.9  // ground Y at this location
    const SH = 0.9  // small cube height (waist-high)
    const LH = 1.8  // large cube height (head-high)

    // Each entry: world-space center (cx, cy, cz) + full extents (w, h, d)
    // cy formula:  base_bottom + height/2
    const cubes: Array<{ id: string; cx: number; cy: number; cz: number; w: number; h: number; d: number }> = [
      // ① Small step — first foothold going north, waist-high
      { id: 'plat-01', cx: 33.1, cy: B + SH / 2,            cz: -31.5, w: 3.2, h: SH, d: 2.2 },

      // ② Large cube — tall step, head-high (use L to vault)
      { id: 'plat-02', cx: 32.0, cy: B + LH / 2,            cz: -29.4, w: 2.8, h: LH, d: 2.5 },

      // ③ Wide landing platform — head-high, broad surface
      { id: 'plat-03', cx: 34.8, cy: B + LH / 2,            cz: -27.8, w: 4.8, h: LH, d: 3.2 },

      // ④ Small cube ON TOP of landing platform — stacked waist step
      { id: 'plat-04', cx: 34.8, cy: B + LH + SH / 2,       cz: -26.8, w: 2.4, h: SH, d: 2.0 },

      // ⑤ East approach — small ground step
      { id: 'plat-05', cx: 36.9, cy: B + SH / 2,            cz: -30.6, w: 2.0, h: SH, d: 2.0 },

      // ⑥ East tower — large cube atop east step (bottom = B+SH)
      { id: 'plat-06', cx: 36.9, cy: B + SH + LH / 2,       cz: -29.6, w: 2.0, h: LH, d: 2.0 },

      // ⑦ Western approach step — small, ground level
      { id: 'plat-07', cx: 30.2, cy: B + SH / 2,            cz: -30.6, w: 2.2, h: SH, d: 2.2 },

      // ⑧ Isolated jump pad — small, further north
      { id: 'plat-08', cx: 31.8, cy: B + SH / 2,            cz: -25.8, w: 1.8, h: SH, d: 1.8 },
    ]

    const meshes: THREE.Mesh[] = []

    for (const c of cubes) {
      // ── Geometry ────────────────────────────────────────────────────────────
      const geo = new THREE.BoxGeometry(c.w, c.h, c.d, 4, 4, 4)

      // ── Material — common lighting shader ───────────────────────────────────
      const uniforms: { [key: string]: { value: any } } = {
        ...THREE.UniformsLib.lights,
        ...sceneLightUniforms(),
        // Sun — shared reference with terrain (auto-updates with scene)
        uSunDirection:       landUniforms?.uSunDirection        ?? { value: new THREE.Vector3(0.5, 0.8, 0.2) },
        uSunColor:           landUniforms?.uSunColor            ?? { value: new THREE.Color(1, 1, 0.9) },
        uSunIntensity:       landUniforms?.uSunIntensity        ?? { value: 1.0 },
        // Spotlight — shared reference
        uSpotlightPosition:  landUniforms?.uSpotlightPosition   ?? { value: new THREE.Vector3(0, 30, 0) },
        uSpotlightDirection: landUniforms?.uSpotlightDirection  ?? { value: new THREE.Vector3(0, -1, 0) },
        uSpotlightColor:     landUniforms?.uSpotlightColor      ?? { value: new THREE.Color(1, 1, 1) },
        uSpotlightIntensity: landUniforms?.uSpotlightIntensity  ?? { value: 0.0 },
        uSpotlightAngle:     landUniforms?.uSpotlightAngle      ?? { value: Math.PI / 8 },
        uSpotlightPenumbra:  landUniforms?.uSpotlightPenumbra   ?? { value: 0.3 },
        uSpotlightDistance:  landUniforms?.uSpotlightDistance   ?? { value: 80 },
        // Per-cube base colour — muted stone/earth tone
        uBaseColor: { value: new THREE.Color(0x6b5e4e) },
      }

      const mat = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms,
        lights: true,
      })

      // ── Mesh ────────────────────────────────────────────────────────────────
      const mesh = new THREE.Mesh(geo, mat)
      mesh.position.set(c.cx, c.cy, c.cz)
      mesh.castShadow    = true
      mesh.receiveShadow = true
      mesh.userData = { id: c.id, type: 'land', landType: 'box' }
      this.scene.add(mesh)

      // ── Collision (land-mesh for ground detection + wall raycasts) ──────────
      this.collisionSystem.addLandMesh(mesh)

      // ── ClimbSystem (AABB for ledge-grab detection) ─────────────────────────
      this.climbSystem.addBox(
        c.id,
        new THREE.Vector3(c.cx, c.cy, c.cz),
        new THREE.Vector3(c.w, c.h, c.d),
      )

      meshes.push(mesh)
    }

    // Also register with camera collision so the camera doesn't clip through
    if (meshes.length > 0) {
      this.cameraManager.addCollisionMeshes(meshes as THREE.Object3D[])
    }

    console.log(`🧱 Built ${cubes.length} climb platform cubes near (33.1, 0.9, -33.6)`)
  }



  private setupEventListeners(): void {
    window.addEventListener('resize', this.onWindowResize.bind(this))
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', this.onWindowResize.bind(this))
      window.visualViewport.addEventListener('scroll', this.onWindowResize.bind(this))
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange.bind(this))
    
    // Click handler for objects
    // Mouse buttons mirror the keyboard: left = K (confirm / talk / pick up /
    // advance / select), right = L (back / cancel / fight). See onCanvasMouseDown.
    // Listen on the container: it is the pointer-lock target, so while the mouse
    // is captured every click is delivered to it (never to the canvas).
    this.container.addEventListener('mousedown', this.onCanvasMouseDown.bind(this))
    this.renderer.domElement.addEventListener('click', this.onCanvasClick.bind(this))
    this.container.addEventListener('contextmenu', this.onCanvasContextMenu.bind(this))
    this.container.addEventListener('pointerdown', (event) => {
      this.setActiveInputMode(event.pointerType === 'touch' ? 'touch' : 'mouse')
    })
    this.renderer.domElement.addEventListener('touchstart', () => {
      this.setActiveInputMode('touch')
    }, { passive: true })
    // Double-click handler for freeview mesh selection & zoom
    this.renderer.domElement.addEventListener('dblclick', this.onCanvasDblClick.bind(this))
    
    // Keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      this.setActiveInputMode('keyboard')
      if (event.key === 'F2' && !event.repeat) {
        event.preventDefault()
        ;(window as any).toggleDebug()
        return
      }
      switch (event.key.toLowerCase()) {
        case 'd':
          if ((event.ctrlKey || event.metaKey) && !event.repeat) {
            event.preventDefault()
            ;(window as any).toggleDebug()
          }
          break
        case 'p':
          if (this.playerController) {
            const poseName = this.playerController.cyclePose()
            console.log(`🧍 Pose: ${poseName}`)
          }
          break
        case 'enter':
          // Return/Enter always toggles pause — works during dialogue, battle, navigation, or any future event.
          // PauseOverlay's own keydown handler handles Enter while the overlay is already open (with stopPropagation).
          if (!this.pauseOverlay.isVisible()) {
            event.preventDefault()
            this.togglePause()
          }
          break
        case 'j':
        case 'x':
          // J or X (gamepad X) — quick-menu ring: Items + Abilities tiers. Same key closes it.
          if (!event.repeat && !(event.target instanceof HTMLInputElement) && this.toggleQuickMenu('keyboard')) {
            event.preventDefault()
          }
          break
        case 'i':
        case 'z':
          // I or Z (gamepad Y) — system Menu. Same key closes it.
          if (!event.repeat && !(event.target instanceof HTMLInputElement) && this.toggleSystemMenu('keyboard')) {
            event.preventDefault()
          }
          break
        case 't':
          // T (gamepad Select) — party skit "where to next?"; again skips it
          if (!event.repeat && !(event.target instanceof HTMLInputElement) && this.partySkits?.toggle('keyboard')) {
            event.preventDefault()
          }
          break
        case 'o':
        case 'u':
          // O / U (gamepad RB / LB) — next / previous field party leader (body swap).
          if (!event.repeat && !(event.target instanceof HTMLInputElement) && this.gameplayInputEnabled) {
            if (this.leaderSwap?.cycle(event.key.toLowerCase() === 'o' ? 1 : -1, 'keyboard')) event.preventDefault()
          }
          break
      }
    })
  }

  private onWindowResize(): void {
    const { width, height } = this.getViewportSize()
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height)
    
    // Update retro post-processing on resize
    if (this.retroPostProcessing) {
      this.retroPostProcessing.handleResize()
    }
    
    const newDeviceType = this.detectDeviceType()
    if (newDeviceType !== this.deviceType) {
      this.deviceType = newDeviceType
      this.adjustCameraForDevice()
    }
  }

  private applyQualitySettings(_tier: QualityTier, settings: QualitySettings): void {
    this.adaptiveQualitySettings = settings
    // Pixel ratio
    this.renderer.setPixelRatio(settings.pixelRatio)

    // Shadow map size & type — only dispose if size actually changed
    if (this.keyLight?.shadow) {
      const currentSize = this.keyLight.shadow.mapSize.width
      if (currentSize !== settings.shadowMapSize) {
        this.keyLight.shadow.mapSize.width = settings.shadowMapSize
        this.keyLight.shadow.mapSize.height = settings.shadowMapSize
        if (this.keyLight.shadow.map) {
          this.keyLight.shadow.map.dispose()
          this.keyLight.shadow.map = null as any
        }
      }
    }
    this.renderer.shadowMap.type = settings.shadowMapType as THREE.ShadowMapType
    this.renderer.shadowMap.needsUpdate = true

    // Sun shafts: off on the low tier, fewer steps on medium
    if (this.godRays) {
      this.godRays.settings.enabled = settings.godRaySteps > 0 && this.godRayUserEnabled
      if (settings.godRaySteps > 0) this.godRays.settings.steps = settings.godRaySteps
    }

    // Post-processing resolution scale (or bypass entirely on low)
    if (this.retroPostProcessing) {
      if (settings.postProcessingEnabled) {
        this.retroPostProcessing.setEnabled(true)
        this.retroPostProcessing.setResolutionScale(settings.resolutionScale)
      } else {
        this.retroPostProcessing.setEnabled(false)
      }
    }

    // Fog distance
    // Aerial-perspective distance follows the quality tier (custom + built-in shaders)
    SCENE_LIGHT_UNIFORMS.uAerialParams.value.y = Math.max(settings.fogFar, SCENE_LIGHT_UNIFORMS.uAerialParams.value.x + 10)
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.far = SCENE_LIGHT_UNIFORMS.uAerialParams.value.y
    }

    // Shadow casting on environment meshes
    if (this.oceanLODSystem) {
      this.oceanLODSystem.setOceanShadowCasting(settings.shadowsCast)
      this.oceanLODSystem.setCloseSegments(settings.oceanSegments)
    }
    if (this.landSystem) {
      this.landSystem.setLandShadowCasting(settings.shadowsCast)
    }

    // Distance LOD thresholds — sync with fog so objects dissolve before pop-in
    this.distanceLOD.setNPCThresholds({
      silhouette: settings.npcSilhouetteDist,
      dissolve: settings.npcDissolveDist,
      hidden: settings.npcHiddenDist,
    })
    this.distanceLOD.setLevelThresholds({
      silhouette: settings.levelSilhouetteDist,
      dissolve: settings.levelDissolveDist,
      hidden: settings.levelHiddenDist,
    })
  }

  private recoverGraphicsPipeline(reason: string): void {
    if (!this.renderer) return

    const { width, height } = this.getViewportSize()
    const safeWidth = Math.max(width, 1)
    const safeHeight = Math.max(height, 1)
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.0)

    this.lastValidViewport = { width: safeWidth, height: safeHeight }

    const canvas = this.renderer.domElement
    canvas.style.display = 'block'
    canvas.style.visibility = 'visible'
    canvas.style.opacity = '1'

    this.renderer.setPixelRatio(pixelRatio)
    this.renderer.setSize(safeWidth, safeHeight)
    this.renderer.setViewport(0, 0, safeWidth, safeHeight)
    this.renderer.setScissorTest(false)
    this.renderer.setRenderTarget(null)
    this.renderer.resetState()

    this.camera.aspect = safeWidth / safeHeight
    this.camera.updateProjectionMatrix()
    if (this.cameraManager) {
      this.cameraManager.refreshViewport(safeWidth, safeHeight)
    }
    if (this.retroPostProcessing) {
      this.retroPostProcessing.forceReset(reason)
    }

    this.renderer.clear(true, true, true)

    if (this.cameraManager) {
      const currentCamera = this.cameraManager.getCamera()
      if (this.retroPostProcessing) {
        this.retroPostProcessing.render(currentCamera)
      } else {
        this.renderer.render(this.scene, currentCamera)
      }
    }

    this.reconcileModalState()

    console.log(`🎥 Graphics pipeline recovered: reason=${reason}, viewport=${safeWidth}x${safeHeight}, mode=${this.cameraManager?.getCurrentMode?.() ?? 'unknown'}`)
  }

  private reconcileModalState(): void {
    if (!this.cameraManager || this.cameraManager.isFading()) return

    const cameraMode = this.cameraManager.getCurrentMode()
    if (cameraMode !== 'dialogue' && (this.dialogueManager?.isDialogueActive() ?? false)) {
      this.dialogueManager?.endDialogue()
    }
  }

  private onVisibilityChange(): void {
    if (document.hidden) {
      this.animationSystem.stop()
    } else {
      this.animationSystem.start()
      // Reset timing so the first frame back doesn't produce a huge delta spike
      this.lastTime = performance.now()
      // Reset adaptive quality samples — the browser may have throttled during background
      adaptiveQuality.resetTelemetry()
    }
  }

  /**
   * Press a key for a moment as if typed, so mouse buttons reach exactly the
   * same consumers as the keyboard (window capture listeners of the ring, menus,
   * pickers and target mode; PlayerController's held-key state for talk / pick
   * up / battle confirm and fight).
   */
  private pressVirtualKey(code: 'KeyK' | 'KeyL'): void {
    const key = code === 'KeyK' ? 'k' : 'l'
    document.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }))
    window.setTimeout(() => {
      document.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true, cancelable: true }))
    }, 120)
  }

  /**
   * Left click / trackpad click = everything K does; right click (two-finger
   * click, Ctrl+click on a trackpad) = everything L does (back / cancel AUTO /
   * leave target mode / fight). A left click also turns mouse look back on
   * after Esc released it.
   */
  private onCanvasMouseDown(event: MouseEvent): void {
    if (event.button !== 0 && event.button !== 2) return
    // Captured: every click belongs to the game. Uncaptured: only clicks on the
    // 3D view itself (overlay buttons / chips keep their own click handlers).
    const captured = document.pointerLockElement === this.container
    if (!captured && event.target !== this.renderer.domElement) return
    if ('ontouchstart' in window && (event as PointerEvent).pointerType === 'touch') return
    if (!this.gameplayInputEnabled || this.cameraManager?.getCurrentMode() === 'freeview') return
    this.setActiveInputMode('mouse')
    event.preventDefault()

    const modal = !!(this.battleSystem?.isBattleActive() || this.dialogueManager?.isDialogueActive()
      || this.inventoryDisplay?.isInventoryActive() || this.menuSystem?.isMenuActive()
      || this.itemPickupSystem?.isBusy() || this.abilityRuntime?.picker?.isOpen()
      || this.fieldTargetMode?.isActive())

    // Right click / two-finger click or tap / Ctrl+click = L
    if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
      if (!modal && this.handleMouseNavigationAction('fight')) return
      this.pressVirtualKey('KeyL')
      return
    }

    // The click is the user gesture the browser needs to capture the pointer
    if (!this.cameraManager.isMouseLook() || !document.pointerLockElement) this.cameraManager.requestMouseLook()

    if (!modal) {
      // Field: talk / pick up directly, otherwise whatever K does
      if (this.handleMouseNavigationAction('talk')) return
      if (this.itemPickupSystem?.handleActionButton('mouse')) return
    }
    this.pressVirtualKey('KeyK')
  }

  private onCanvasClick(event: MouseEvent): void {
    // Debug only: mesh pick + pulse in freeview (gameplay clicks go through onCanvasMouseDown)
    if (this.cameraManager?.getCurrentMode() !== 'freeview') return

    const rect = this.renderer.domElement.getBoundingClientRect()
    const mouse = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    )
    
    // Use CameraManager's active camera for raycasting
    const activeCamera = this.cameraManager.getCamera() as THREE.PerspectiveCamera
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(mouse, activeCamera)
    
    // Get ALL meshes in the scene (recursive traversal)
    const allMeshes: THREE.Mesh[] = []
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        allMeshes.push(object)
      }
    })
    
    const intersects = raycaster.intersectObjects(allMeshes)
    
    if (intersects.length > 0) {
      const clickedObject = intersects[0].object as THREE.Mesh
      const point = intersects[0].point
      
      // Find the mesh index in scene traversal order
      // const meshIndex = allMeshes.findIndex(mesh => mesh.uuid === clickedObject.uuid) // Unused for now
      
      // Enhanced mesh identification
      // console.group('🎯 Mesh Click Detection')
      // console.log('🔢 Mesh Index:', meshIndex >= 0 ? meshIndex : 'Not found')
      // console.log('📍 Clicked Mesh:', clickedObject)
      // console.log('🏷️  User Data:', clickedObject.userData)
      // console.log('📏 Distance from Camera:', distance.toFixed(2))
      // console.log('🎯 World Position:', {
      //   x: point.x.toFixed(2),
      //   y: point.y.toFixed(2),
      //   z: point.z.toFixed(2)
      // })
      // console.log('📐 Mesh Position:', {
      //   x: clickedObject.position.x.toFixed(2),
      //   y: clickedObject.position.y.toFixed(2),
      //   z: clickedObject.position.z.toFixed(2)
      // })
      // console.log('📏 Mesh Scale:', {
      //   x: clickedObject.scale.x.toFixed(2),
      //   y: clickedObject.scale.y.toFixed(2),
      //   z: clickedObject.scale.z.toFixed(2)
      // })
      // console.log('🎨 Material Type:', clickedObject.material.constructor.name)
      
      // Identify mesh type based on userData or material properties
      let meshType = 'Unknown'
      // let meshDescription = '' // Unused for now
      
      if (clickedObject.userData.type) {
        meshType = clickedObject.userData.type
        // meshDescription = clickedObject.userData.id || 'No ID' // Unused for now
      } else if (clickedObject.userData.id) {
        meshType = 'Identified'
        // meshDescription = clickedObject.userData.id // Unused for now
      } else {
        // Try to identify by material or geometry properties
        if (clickedObject.material instanceof THREE.ShaderMaterial) {
          if (clickedObject.material.uniforms?.uWaterColor) {
            meshType = 'Ocean'
            // meshDescription = 'Ocean LOD System' // Unused for now
          } else if (clickedObject.material.uniforms?.uLandColor) {
            meshType = 'Land'
            // meshDescription = 'Terrain System' // Unused for now
          } else {
            meshType = 'Shader'
            // meshDescription = 'Custom Shader Material' // Unused for now
          }
        } else if (clickedObject.material instanceof THREE.MeshStandardMaterial) {
          meshType = 'Standard'
          // meshDescription = 'Standard Material Mesh' // Unused for now
        }
      }
      
      // console.log('🔍 Mesh Type:', meshType)
      // console.log('📝 Description:', meshDescription)
      // console.log('🆔 Object UUID:', clickedObject.uuid)
      // console.log(`📋 Use: moveMesh(${meshIndex}, yOffset) to move this mesh`)
      // console.groupEnd()
      
      // Create highlight animation only for small meshes (exclude ocean and land)
      if (meshType !== 'Ocean' && meshType !== 'ocean' && meshType !== 'Land' && meshType !== 'land') {
      const originalScale = clickedObject.scale.clone()
      const highlightAnimation = this.animationSystem.createAnimation(clickedObject, {
        duration: 200,
        easing: Easing.easeOutQuad,
        yoyo: true,
        onComplete: () => clickedObject.scale.copy(originalScale)
      })
      highlightAnimation.to({ scale: originalScale.clone().multiplyScalar(1.3) }).start()
      this.animationSystem.addAnimation(highlightAnimation)
      } else {
        // For large meshes (ocean/land), just log a special message
        if (meshType === 'Ocean' || meshType === 'ocean') {
          // console.log('🌊 Ocean mesh clicked - no highlight animation (too large)')
        } else if (meshType === 'Land' || meshType === 'land') {
          // console.log('🏔️ Land mesh clicked - no highlight animation (too large)')
        }
      }

    } else {
      // console.log('❌ No mesh clicked - clicked on empty space')
    }
  }

  private onCanvasContextMenu(event: MouseEvent): void {
    // Right click is handled on mousedown (= L); only suppress the browser menu here.
    event.preventDefault()
  }

  private handleMouseNavigationAction(action: 'talk' | 'fight'): boolean {
    if (!this.gameplayInputEnabled || !this.cameraManager) {
      traceInputCommand({ source: 'mouse', target: 'main', command: action, result: 'blocked', details: { reason: 'gameplay-disabled-or-missing-camera' } })
      return false
    }
    if (this.cameraManager.isFading()) {
      traceInputCommand({ source: 'mouse', target: 'main', command: action, result: 'blocked', details: { reason: 'camera-fading' } })
      return false
    }
    if (this.dialogueManager?.isDialogueActive() || this.battleSystem?.isBattleActive()) {
      traceInputCommand({ source: 'mouse', target: 'main', command: action, result: 'blocked', details: { reason: 'modal-active' } })
      return false
    }

    const mode = this.cameraManager.getCurrentMode()
    if (mode === 'dialogue' || mode === 'battle' || mode === 'freeview') {
      traceInputCommand({ source: 'mouse', target: 'main', command: action, result: 'blocked', details: { reason: 'camera-mode', mode } })
      return false
    }

    if (action === 'talk') {
      const consumed = this.dialogueManager?.handleActionButton('mouse') ?? false
      traceInputCommand({ source: 'mouse', target: 'main', command: action, result: consumed ? 'consumed' : 'ignored', details: { mode } })
      return consumed
    }

    const consumed = this.battleSystem?.handleAttackButton('mouse') ?? false
    traceInputCommand({ source: 'mouse', target: 'main', command: action, result: consumed ? 'consumed' : 'ignored', details: { mode } })
    return consumed
  }

  /**
   * Double-click handler: in freeview mode, raycast and zoom to selected mesh.
   */
  private onCanvasDblClick(event: MouseEvent): void {
    if (this.cameraManager.getCurrentMode() !== 'freeview') return

    const rect = this.renderer.domElement.getBoundingClientRect()
    const mouse = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    )

    const activeCamera = this.cameraManager.getCamera() as THREE.PerspectiveCamera
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(mouse, activeCamera)

    const allMeshes: THREE.Mesh[] = []
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        allMeshes.push(object)
      }
    })

    const intersects = raycaster.intersectObjects(allMeshes)
    if (intersects.length > 0) {
      const clickedObject = intersects[0].object as THREE.Mesh
      const point = intersects[0].point
      this.zoomToSelection(clickedObject, point)
    }
  }

  // ============================================================================
  // FREEVIEW MESH SELECTION & ZOOM
  // ============================================================================

  /**
   * In freeview mode, zoom OrbitControls to the bounding box of the
   * clicked mesh (or its parent group).  Walks up the hierarchy to find
   * the nearest meaningful group so that multi-mesh models are framed as
   * a unit.
   */
  private zoomToSelection(clickedMesh: THREE.Object3D, hitPoint: THREE.Vector3): void {
    // Walk up to find a meaningful parent group (skip Scene)
    let target: THREE.Object3D = clickedMesh
    let parent = clickedMesh.parent
    while (parent && !(parent instanceof THREE.Scene)) {
      // If the parent is a Group / Object3D with a name or userData.id, treat it as the unit
      if (parent instanceof THREE.Group || (parent.children.length > 1 && parent.name)) {
        target = parent
        break
      }
      parent = parent.parent
    }

    // Compute world-space bounding box of the selection
    const box = new THREE.Box3().setFromObject(target)
    if (box.isEmpty()) return

    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3())
    const maxDim = Math.max(size.x, size.y, size.z)
    const freeCamera = this.cameraManager.getFreeViewCamera()
    const fov = freeCamera.fov * (Math.PI / 180)
    // Distance so the bounding sphere roughly fills 60 % of the viewport
    const fitDistance = Math.max(maxDim / (2 * Math.tan(fov / 2)) * 1.4, 2)

    const orbitControls = this.cameraManager.getOrbitControls()

    // Smoothly animate target & camera position
    const startTarget = orbitControls.target.clone()
    const startPos = freeCamera.position.clone()

    // Desired camera position: keep same direction but at fitDistance from center
    const direction = startPos.clone().sub(startTarget).normalize()
    const endPos = center.clone().add(direction.multiplyScalar(fitDistance))

    const duration = 600 // ms
    const startTime = performance.now()

    const animateZoom = () => {
      const elapsed = performance.now() - startTime
      const t = Math.min(elapsed / duration, 1)
      // Ease-out cubic
      const ease = 1 - Math.pow(1 - t, 3)

      orbitControls.target.lerpVectors(startTarget, center, ease)
      freeCamera.position.lerpVectors(startPos, endPos, ease)
      orbitControls.update()

      if (t < 1) {
        requestAnimationFrame(animateZoom)
      } else {
        this.showTemporaryMessage(`Selected: ${target.name || target.type} (${target.children.length} children)`, 2000)
      }
    }
    requestAnimationFrame(animateZoom)
  }

  private animate(): void {
    const animate = (currentTime: number) => {
      requestAnimationFrame(animate)
      
      // Start performance monitoring
      performanceMonitor.startFrame()
      
      // Calculate delta time for physics
      const deltaTime = Math.min((currentTime - (this.lastTime || currentTime)) / 1000, 0.1)
      this.lastTime = currentTime
      this.frameCount++
      
      // Global pause: top of the hierarchy. Nothing updates — not the world, menu,
      // inventory, or playtime clock. Only the last frame is re-rendered.
      if (this.pauseManager.getPaused()) {
        const pauseCamera = this.cameraManager.getCamera()
        if (this.retroPostProcessing) {
          this.retroPostProcessing.render(pauseCamera)
        } else {
          this.renderer.render(this.scene, pauseCamera)
        }
        return
      }
      
      // Update controls (camera system manages this internally now)
      // this.controls.update()
      
      // Update camera manager
      this.cameraManager.update(deltaTime)
      
      // Update player controller (physics, movement, collision)
      // Menu / navigation inventory / item pickup: world simulation frozen, clock + UI keep running.
      const inMenu = (this.menuSystem?.isMenuActive() ?? false) ||
        isSlotPickerOpen() ||
        (this.inventoryDisplay?.freezesWorld() ?? false) ||
        (this.abilityRuntime?.isPickerOpen() ?? false) ||
        (this.itemPickupSystem?.isBusy() ?? false)
      if (!inMenu) {
        this.playerController.update(deltaTime)
      } else {
        this.playerController.suppressHeldActions()
        if (this.inventoryDisplay?.freezesWorld()) this.playerController.updateTouchCamera()
      }

      // Update dominant light selection for the character shader
      this.updateCharacterLighting()
      
      // Update HUD with current data (throttled to every 3rd frame)
      if (this.frameCount % 3 === 0) {
        this.updateHUD(deltaTime)
      }
      
      // Update collision system (gravity, collision resolution) - throttled for performance
      performanceMonitor.startCollisionCheck()
      if (!inMenu) this.collisionSystem.updateDynamicObjects(deltaTime)
      performanceMonitor.endCollisionCheck()
      
      // Update animation system
      this.animationSystem.update(currentTime)

      // Update character skeletal animations
      if (this.playerAnimStateMachine) {
        this.playerAnimStateMachine.setParams(this.getPlayerAnimParams())
        this.playerAnimStateMachine.update(deltaTime)
      }

      // Update NPC systems
      try {
        this.reconcileModalState()
        const inDialogue = this.dialogueManager?.isDialogueActive() ?? false
        const inBattle = this.battleSystem?.isBattleActive() ?? false

        // Distance LOD: update material swaps, visibility, dither dissolve
        const lodCamera = this.cameraManager?.getCamera() ?? this.camera
        this.distanceLOD.update(lodCamera)

        // Sync NPC animation LOD to distance tiers
        if (this.npcSystem) {
          const playerPos = this.playerController.getPosition()
          for (const npc of this.npcSystem.getAllNPCs()) {
            const dist = npc.position.distanceTo(playerPos)
            const tier = this.distanceLOD.getTier(npc.model)
            if (tier === DistanceTier.HIDDEN) {
              this.characterAnimationSystem.setAnimFrozen(npc.id, true)
            } else if (tier === DistanceTier.DISSOLVE || tier === DistanceTier.SILHOUETTE) {
              this.characterAnimationSystem.setAnimFrozen(npc.id, false)
              this.characterAnimationSystem.setAnimLODSkip(npc.id, dist < 40 ? 1 : 3)
            } else {
              this.characterAnimationSystem.setAnimFrozen(npc.id, false)
              this.characterAnimationSystem.setAnimLODSkip(npc.id, 0)
            }
          }
        }

        // Update AI first so animation state reads the current movement on the same frame.
        // AI is also suppressed during the Menu Event state.
        if (this.npcAISystem && !inDialogue && !inBattle && !inMenu) {
          this.npcAISystem.setPlayerPosition(this.playerController.getPosition())
          this.npcAISystem.setPlayerYaw(this.playerController.getFacingYaw())
          this.npcAISystem.update(deltaTime)
        }
        // Keep NPC animation mixers running (for talking anim) but freeze AI movement
        if (this.npcSystem) this.npcSystem.update(deltaTime)
        if (this.dialogueManager && !inBattle && !inMenu) {
          this.dialogueManager.update(this.playerController.getPosition())
        }
        if (this.battleSystem && !inMenu) {
          this.battleSystem.update(this.playerController.getPosition())
        }
        if (this.spawnSystem && !inDialogue && !inBattle && !inMenu) {
          this.spawnSystem.update(deltaTime, this.playerController.getPosition())
        }
        if (this.itemPickupSystem) {
          const otherModal = inDialogue || inBattle ||
            (this.menuSystem?.isMenuActive() ?? false) ||
            (this.inventoryDisplay?.isInventoryActive() ?? false)
          this.itemPickupSystem.update(deltaTime, !otherModal)
        }
        if (this.menuSystem) {
          this.menuSystem.update(deltaTime)
        }
        this.jumpSpots?.update()
        this.partySkits?.update()
        // Held d-pad / stick repeats only inside the Quick and Deep Menus
        this.gamepadHandler?.setMenuNavRepeat(
          (this.menuSystem?.isMenuActive() ?? false) || (this.inventoryDisplay?.isInventoryActive() ?? false))
        if (this.abilityRuntime) {
          const exploring = !inDialogue && !inBattle && !inMenu && !this.pauseManager.getPaused()
          this.abilityRuntime.update(exploring ? deltaTime : 0, exploring)
        }
        {
          const exploring = !inDialogue && !inBattle && !inMenu && !this.pauseManager.getPaused()
          if (!this.pauseManager.getPaused()) this.playtimeSec += deltaTime
          this.savePoints?.update(deltaTime, exploring)
          if (exploring) this.leaderSwap?.update(deltaTime)
          this.leaderSwap?.setChipVisible(exploring && this.gameplayInputEnabled)
        }
        if (this.inventoryDisplay?.isInventoryActive()) {
          this.inventoryDisplay.update(deltaTime)
        }
        this.refreshMobileControlState()
      } catch (e) {
        // Prevent NPC errors from freezing the game loop
        console.warn('NPC update error:', e)
      }

      this.characterAnimationSystem.update(deltaTime)
      // Foot IK edits the freshly sampled pose (must run after the mixer)
      this.syncPartyFootIK()
      this.footIK?.update(deltaTime)

      // Update animation-synced battle sequencer (polls mixer time, fires camera cuts)
      this.battleAnimSync?.update(deltaTime)

      // Cast choreography beats, then GLSL VFX (both frozen by pause — the pause branch returns above)
      this.castPresenter?.update(deltaTime)
      this.vfxSystem?.update(deltaTime)
      this.moonHUD?.update()
      
      // Update shader material uniforms for all ObjectManager objects
      this.objectManager.getAllObjects().forEach((managedObject) => {
        const mesh = managedObject.mesh
        // The hologram is the save Keeper's halo — KeeperEffects drives its uniforms.
        if (managedObject.id === 'hologram' && this.savePoints) return
        if (mesh.material instanceof THREE.ShaderMaterial && mesh.material.uniforms) {
          // Only update if uniforms exist
          if (mesh.material.uniforms.uTime) {
            mesh.material.uniforms.uTime.value = currentTime * 0.001
          }
          
          // Add type-specific amplitude variations
          if (mesh.material.uniforms.uAmplitude) {
            if (managedObject.id === 'hologram') {
              mesh.material.uniforms.uAmplitude.value = 0.15 + Math.sin(currentTime * 0.0008) * 0.05
            }
          }
        }
      })

      // Update ocean LOD system
      if (this.oceanLODSystem) {
        this.oceanLODSystem.update(currentTime)
      }

      this.treeSway?.update(currentTime)

      // A battle / dialogue / pause cancels field aiming (nothing is spent)
      if (this.fieldTargetMode?.isActive() && (this.battleSystem?.isBattleActive()
        || this.dialogueManager?.isDialogueActive() || this.pauseManager.getPaused())) {
        this.fieldTargetMode.end(false)
      }
      this.fieldTargetMode?.update(deltaTime)

      // Sun shadow frustum follows the player; lanterns follow the nearest anchors
      this.updateShadowFollow()
      const playerMeshForLights = this.playerController?.getMesh()
      if (playerMeshForLights) this.localLights?.update(deltaTime, playerMeshForLights.position)

      // Update land system
      if (this.landSystem) {
        this.landSystem.update(currentTime)
      }

      // Update sky system for automatic day/night cycle (throttled — sun moves very slowly)
      // Skipped while the sun is frozen via debug GUI or legacy debugState.
      if (this.sky && this.frameCount % 10 === 0 && !this.debugState.freezeSun && !this.sunCycle.frozen) {
        this.skyConfig.elevation = Math.sin(currentTime * this.sunCycle.speed) * 45 + 15 // -30 to 60 degrees
        this.updateSunPosition()
      }
      
      // Update debug stats
      if (this.debugState.stats) {
        this.debugState.stats.update()
      }
      
      // Start render timing
      performanceMonitor.startRender()
      
      // Render with current camera from camera manager
      const currentCamera = this.cameraManager.getCamera()
      
      // TEMP: Debug logging for camera and rendering on mobile
      if (this.frameCount === 1) { // Log on first frame
        console.log(`🎥 First frame render check:`)
        console.log(`  - Current camera: ${currentCamera.name}`)
        console.log(`  - Camera position:`, currentCamera.position)
        console.log(`  - Scene children count: ${this.scene.children.length}`)
        console.log(`  - Renderer size:`, this.renderer.getSize(new THREE.Vector2()))
        console.log(`  - Canvas size: ${this.renderer.domElement.width}x${this.renderer.domElement.height}`)
        console.log(`  - Device type: ${this.deviceType}`)
        console.log(`  - Ambient light:`, this.ambientLight ? 'exists' : 'missing')
        console.log(`  - Key light:`, this.keyLight ? 'exists' : 'missing')
        console.log(`  - Renderer info:`, {
          programs: this.renderer.info.programs?.length || 0,
          memory: this.renderer.info.memory,
          render: this.renderer.info.render
        })
        
        // Check for shader materials
        let shaderCount = 0
        let standardCount = 0
        this.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            if (obj.material instanceof THREE.ShaderMaterial) shaderCount++
            else if (obj.material instanceof THREE.MeshStandardMaterial) standardCount++
          }
        })
        console.log(`  - Materials: ${shaderCount} shader, ${standardCount} standard`)
        
        if ('zoom' in currentCamera) {
          console.log(`  - Camera zoom: ${(currentCamera as any).zoom}`)
        }
      }
      
      // (Periodic camera log removed — use debug GUI for camera info)
      
      // Render with retro post-processing
      if (this.retroPostProcessing) {
        this.retroPostProcessing.render(currentCamera)
      } else {
        // Fallback to normal render
        this.renderer.render(this.scene, currentCamera)
      }
      
      // End render timing and performance monitoring
      performanceMonitor.endRender()
      performanceMonitor.endFrame()

      // Adaptive quality — feed current FPS
      const instantFps = deltaTime > 0 ? 1 / deltaTime : 60
      adaptiveQuality.update(instantFps)
    }
    
    animate(performance.now())
  }

  private isGamepadInputActive(input: GamepadPlayerInput): boolean {
    return (
      input.movement.lengthSq() > 0.0001 ||
      input.camera.lengthSq() > 0.0001 ||
      input.jump ||
      input.run ||
      input.action ||
      input.menu ||
      input.confirmPressed ||
      input.fightPressed ||
      input.quickMenuPressed ||
      input.systemMenuPressed ||
      input.navigateY !== 0 ||
      input.navigateX !== 0
    )
  }

  private getNeutralGamepadInput(): GamepadPlayerInput {
    return {
      movement: new THREE.Vector2(),
      camera: new THREE.Vector2(),
      jump: false,
      run: false,
      action: false,
      menu: false,
      confirmPressed: false,
      fightPressed: false,
      quickMenuPressed: false,
      systemMenuPressed: false,
      navigateY: 0,
      navigateX: 0,
    }
  }

  /**
   * J / gamepad X — the Quick Menu ring (Items + Abilities tiers). The same
   * control opens and closes it; there is no cancel button.
   * Field → 'navigation' ring · dialogue → 'dialogue' ring (items + abilities, placed in the dialogue shot).
   * Not available in battle: items and abilities come from the ITM / ABL action icons.
   */
  private toggleQuickMenu(source: 'keyboard' | 'gamepad' | 'touch'): boolean {
    const inv = this.inventoryDisplay
    if (!inv || this.pauseManager.getPaused() || this.pauseOverlay.isVisible()) return false
    if (this.menuSystem?.isMenuActive() || this.itemPickupSystem?.isBusy() || this.abilityRuntime?.isPickerOpen()) return false
    if (this.abilityRuntime?.isCasting() && !inv.isInventoryActive()) return false
    if (this.battleSystem?.isBattleActive()) {
      traceInputCommand({ source, target: 'main', command: 'quick-menu', result: 'blocked', details: { reason: 'battle-active' } })
      return false
    }
    traceInputCommand({ source, target: 'main', command: 'quick-menu', result: 'executed' })
    if (inv.isInventoryActive()) inv.close()
    else inv.open(this.dialogueManager?.isDialogueActive() ? 'dialogue' : 'navigation')
    return true
  }

  /** I / gamepad Y / ≡ — the system Menu. Same control opens and closes it. */
  private toggleSystemMenu(source: 'keyboard' | 'gamepad' | 'touch'): boolean {
    const menu = this.menuSystem
    if (!menu || this.pauseManager.getPaused() || this.pauseOverlay.isVisible()) return false
    if (!menu.isMenuActive() && (
      this.itemPickupSystem?.isBusy() ||
      this.dialogueManager?.isDialogueActive() ||
      this.battleSystem?.isBattleActive() ||
      this.inventoryDisplay?.isInventoryActive() ||
      this.abilityRuntime?.isPickerOpen()
    )) return false
    traceInputCommand({ source, target: 'main', command: 'system-menu', result: 'executed' })
    menu.toggle(this.getMenuStats())
    return true
  }

  /** Field abilities are usable only while freely exploring. */
  private canUseFieldAbilities(): boolean {
    return !!this.abilityRuntime &&
      !this.abilityRuntime.isPickerOpen() &&
      !this.pauseOverlay.isVisible() &&
      !this.pauseManager.getPaused() &&
      !this.itemPickupSystem?.isBusy() &&
      !this.dialogueManager?.isDialogueActive() &&
      !this.battleSystem?.isBattleActive() &&
      !this.menuSystem?.isMenuActive() &&
      !this.inventoryDisplay?.isInventoryActive()
  }

  /**
   * Gamepad routing while a modal owns input. Returns true when the input was
   * consumed (the caller then skips its own X/Y toggles for this frame, so a
   * press that closes a menu can't immediately reopen it).
   */
  private handleModalGamepadInput(input: GamepadPlayerInput): boolean {
    let consumed = false

    // Destination chooser (Teleport) sits above everything: ◀▶ + confirm only.
    const picker = this.abilityRuntime?.picker
    if (picker?.isOpen()) {
      const dir = input.navigateX || -input.navigateY
      if (dir) picker.navigate(dir > 0 ? 1 : -1)
      if (input.confirmPressed) picker.confirm()
      return true
    }

    if (this.itemPickupSystem?.isBusy()) {
      if (input.confirmPressed) this.itemPickupSystem.handleConfirmInput('gamepad')
      return true
    }

    // Field target mode: ◀▶ (or ▲▼) choose, A select / cast, B or X back,
    // LB / RB snap the lock to the previous / next target (right stick orbits).
    if (this.fieldTargetMode?.isActive()) {
      const dir = input.navigateX || -input.navigateY
      if (dir) this.fieldTargetMode.navigate(dir > 0 ? 1 : -1)
      if (input.confirmPressed) this.fieldTargetMode.confirm()
      else if (input.fightPressed || input.quickMenuPressed) this.fieldTargetMode.back()
      else if (input.leaderNextPressed || input.leaderPrevPressed) this.fieldTargetMode.cycleLock(input.leaderNextPressed ? 1 : -1)
      return true
    }

    // Quick-menu ring: ◀▶ slots, ▲▼ tiers, A use. Field: X closes. Battle: B steps back.
    if (this.inventoryDisplay?.isInventoryActive()) {
      if (input.navigateX !== 0) this.inventoryDisplay.handleNavigateInput(input.navigateX > 0 ? 1 : -1)
      if (input.navigateY !== 0) this.inventoryDisplay.handleTierInput(input.navigateY > 0 ? 1 : -1)
      if (input.confirmPressed) this.inventoryDisplay.handleConfirmInput()
      if (this.battleSystem?.isBattleActive()) {
        if (input.fightPressed) this.battleSystem.handleBackInput('gamepad')
      } else if (input.quickMenuPressed) {
        this.inventoryDisplay.close()
      }
      return true
    }

    // System Menu: ◀▶ cards, ▲▼ rows, A select, Y close.
    if (this.menuSystem?.isMenuActive()) {
      // Right stick turns the PARTY card turntable.
      if (Math.abs(input.camera.x) > 0.2) spinTurntable(input.camera.x * 0.06)
      if (input.navigateX !== 0) this.menuSystem.handleCardNavigate(input.navigateX > 0 ? 1 : -1)
      if (input.navigateY !== 0) this.menuSystem.handleRowNavigate(input.navigateY > 0 ? -1 : 1)
      if (input.confirmPressed) this.menuSystem.handleConfirm()
      if (input.systemMenuPressed) this.menuSystem.close()
      return true
    }

    // Battle: ◀▶ (or ▲▼) action → A → ◀▶ target → A. B steps back one layer (and stops AUTO).
    if (this.battleSystem?.isBattleActive()) {
      const dir = input.navigateX || -input.navigateY
      if (dir) consumed = this.battleSystem.handleHorizontalInput(dir > 0 ? 1 : -1, 'gamepad') || consumed
      if (input.confirmPressed) consumed = this.battleSystem.handleConfirmActionButton('gamepad') || consumed
      if (input.fightPressed) consumed = this.battleSystem.handleBackInput('gamepad') || consumed
      // X in battle: the Auto menu (Replay · Auto-Act · Set-Actions · Macros). Y does nothing.
      if (input.quickMenuPressed) consumed = this.battleSystem.handleMacroInput('gamepad') || true
      if (input.systemMenuPressed) consumed = true
      return consumed
    }

    if (this.dialogueManager?.isDialogueActive()) {
      if (input.navigateY > 0) consumed = this.dialogueManager.handleNavigateInput(-1, 'gamepad') || consumed
      if (input.navigateY < 0) consumed = this.dialogueManager.handleNavigateInput(1, 'gamepad') || consumed
      if (input.navigateX > 0) consumed = this.dialogueManager.handleClusterNavigate(1, 'gamepad') || consumed
      if (input.navigateX < 0) consumed = this.dialogueManager.handleClusterNavigate(-1, 'gamepad') || consumed
      if (input.confirmPressed) consumed = this.dialogueManager.handleConfirmInput('gamepad') || consumed
      return consumed
    }

    return false
  }

  /** Free roaming: no battle, dialogue, menu, picker, pickup, target mode or pause. */
  private isFieldFree(): boolean {
    return this.gameplayInputEnabled &&
      !this.pauseManager.getPaused() &&
      !(this.battleSystem?.isBattleActive() ?? false) &&
      !(this.dialogueManager?.isDialogueActive() ?? false) &&
      !(this.menuSystem?.isMenuActive() ?? false) &&
      !(this.inventoryDisplay?.isInventoryActive() ?? false) &&
      !(this.itemPickupSystem?.isBusy() ?? false) &&
      !(this.abilityRuntime?.picker?.isOpen() ?? false) &&
      !(this.fieldTargetMode?.isActive() ?? false) &&
      !isSlotPickerOpen() &&
      !(this.cameraManager?.isFading() ?? false)
  }

  private setActiveInputMode(mode: ActiveInputMode): void {
    if (this.activeInputMode === mode) return
    traceInputCommand({ source: 'system', target: 'main', command: 'active-input-mode', result: 'forwarded', details: { from: this.activeInputMode, to: mode } })
    this.activeInputMode = mode
    this.dialogueManager?.setInputMode(mode)
    this.battleSystem?.setInputMode(mode)
    this.inventoryDisplay?.setInputMode(mode)
    this.menuSystem?.setInputMode(mode)
    this.pauseOverlay.setInputMode(mode)
    this.itemPickupSystem?.setInputMode(mode)
    this.refreshMobileControlState()
  }

  private refreshMobileControlState(): void {
    if (!this.mobileButtons.start) return

    const touchUiVisible = this.inputMethods.includes('touch')

    // IC pause button — always visible on touch devices
    if (this.mobileButtons.start) {
      this.mobileButtons.start.style.display = touchUiVisible ? 'block' : 'none'
      this.mobileButtons.start.title = 'Pause'
    }

    // Deep Menu ≡ and Quick Menu ⚡ — touch devices, hidden during battle (battle uses its action icons)
    const inBattle = this.battleSystem?.isBattleActive() ?? false
    if (this.mobileButtons.menu) {
      this.mobileButtons.menu.style.display = touchUiVisible && !inBattle ? 'flex' : 'none'
      this.mobileButtons.menu.title = 'Deep Menu'
    }
    if (this.mobileButtons.quick) {
      this.mobileButtons.quick.style.display = touchUiVisible && !inBattle ? 'flex' : 'none'
    }

    // Legacy A/B/ESC buttons are removed; ensure they stay hidden
    if (this.mobileButtons.confirm) this.mobileButtons.confirm.style.display = 'none'
    if (this.mobileButtons.attack) this.mobileButtons.attack.style.display = 'none'
    if (this.mobileButtons.escape) this.mobileButtons.escape.style.display = 'none'
  }

  // Legacy methods moved to ConsoleCommands module for better organization
  // Use help() in console to see available commands

  setPlayerPosition(x: number, y: number, z: number): void {
    this.playerController.setPosition(new THREE.Vector3(x, y, z))
  }

  getPlayerStatus(): void {
    // console.log('Player Status:', this.playerController.getStatus())
  }

  togglePlayerDebug(): void {
    if (this.playerController) {
      const isVisible = this.playerController.isDebugWireframeVisible()
      this.playerController.setDebugVisible(!isVisible)
      // console.log(`🎮 Player debug wireframe ${!isVisible ? 'enabled' : 'disabled'}`)
    }
  }

  testCollisionAtPlayerPosition(): void {
    if (this.playerController) {
      const position = this.playerController.getPosition()
      this.collisionSystem.debugCollisionTest(position)
    }
  }

  testPlayerCollision(): void {
    if (this.playerController && this.collisionSystem) {
      const position = this.playerController.getPosition()
      console.log('🧪 Testing player collision detection...')
      console.log(`Player position: (${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)})`)
      
      // Test collision at player position
      const collision = this.collisionSystem.checkCollision('player', position)
      console.log('Collision result:', collision)
      
      // Test ground height at player position
      const groundHeight = this.collisionSystem.getGroundHeight(position.x, position.z)
      console.log(`Ground height at (${position.x.toFixed(2)}, ${position.z.toFixed(2)}): ${groundHeight.toFixed(2)}`)
      
      // Test collision at origin
      console.log('🧪 Testing collision at origin (0, 10, 0)...')
      this.collisionSystem.debugCollisionTest(new THREE.Vector3(0, 10, 0))
    }
  }

  testCollisionAtPosition(x: number, y: number, z: number): void {
    const position = new THREE.Vector3(x, y, z)
    this.collisionSystem.debugCollisionTest(position)
  }

  getCollisionSystem(): any {
    return this.collisionSystem
  }

  getLandSystem(): LandSystem | null {
    return this.landSystem
  }

  getHUDSystem(): HUDSystem {
    return this.hudSystem
  }

  /**
   * Update HUD with current game data
   */
  private updateHUD(deltaTime: number): void {
    // Get player data
    const playerStatus = this.playerController.getStatus()
    const playerPosition = this.playerController.getPosition()
    const playerVelocity = this.playerController.getVelocity()
    const terrainHeight = this.collisionSystem.getTerrainHeight(playerPosition.x, playerPosition.z)
    
    // Get input states from player controller
    const inputState = this.playerController.getInputState()
    
    // Get performance data
    const fps = Math.round(1 / deltaTime)
    
    // Get renderer info
    const renderInfo = this.renderer.info
    
    // Prepare HUD data
    const hudData: Partial<HUDData> = {
      // Player state
      position: {
        x: playerPosition.x,
        y: playerPosition.y,
        z: playerPosition.z
      },
      velocity: {
        x: playerVelocity.x,
        y: playerVelocity.y,
        z: playerVelocity.z
      },
      onGround: (playerStatus as any).onGround,
      terrainHeight: terrainHeight,
      groundHeight: (playerStatus as any).groundHeight,
      centerDelta: (playerStatus as any).centerDelta,
      snapApplied: (playerStatus as any).snapApplied,
      
      // Input states
      keys: {
        w: inputState.forward,
        a: inputState.left,
        s: inputState.backward,
        d: inputState.right,
        shift: inputState.run
      },
      mouse: {
        x: inputState.mouseX || 0,
        y: inputState.mouseY || 0,
        leftButton: inputState.mouseLeft || false,
        rightButton: inputState.mouseRight || false
      },
      
      // Gamepad state
      gamepad: this.inputSystem.isGamepadConnected() ? (() => {
        const gamepadState = this.inputSystem.getGamepadState()!
        return {
          connected: gamepadState.connected,
          id: gamepadState.id,
          leftStick: {
            x: gamepadState.axes.leftStickX,
            y: gamepadState.axes.leftStickY
          },
          rightStick: {
            x: gamepadState.axes.rightStickX,
            y: gamepadState.axes.rightStickY
          },
          buttons: {
            a: gamepadState.buttons.a,
            b: gamepadState.buttons.b,
            x: gamepadState.buttons.x,
            y: gamepadState.buttons.y,
            lb: gamepadState.buttons.lb,
            rb: gamepadState.buttons.rb,
            lt: gamepadState.buttons.lt,
            rt: gamepadState.buttons.rt
          }
        }
      })() : undefined,
      
      // System states
      mode: this.cameraManager.getCurrentMode(),
      fps: fps,
      
      // Performance
      triangles: renderInfo.render.triangles,
      drawCalls: renderInfo.render.calls,

      // Adaptive quality telemetry (debug-only)
      ...(this.debugState.active ? (() => {
        const qt = adaptiveQuality.getTelemetry()
        return {
          qualityTier: `${qt.currentTier.toUpperCase()}${qt.lockedTier ? ' (LOCKED)' : ''}`,
          qualityFpsRange: `${qt.minFps}–${qt.maxFps}`,
        }
      })() : {}),
    }
    
    // Update HUD
    this.hudSystem.updateData(hudData)
  }

  /**
   * Dispose of the Parameter GUI
   */
  public dispose(): void {
    // Dispose of Parameter Integration
    if (this.parameterIntegration) {
      this.parameterIntegration.dispose()
    }
    
    // Dispose of Parameter GUI
    if (this.parameterGUI) {
      this.parameterGUI.dispose()
    }
    
    // Dispose of Parameter Manager
    if (this.parameterManager) {
      this.parameterManager.dispose()
    }
  }

  /**
   * Show initial help overlay
   */
  private showInitialHelp(): void {
    // Help overlay removed - instructions moved to INSTRUCTIONS.md
    // Users can access instructions via console help() command or read the markdown file
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

const cameraConfig: CameraConfig = {
  fov: 75,
  aspect: window.innerWidth / window.innerHeight,
  near: 0.1, // Balanced to prevent z-fighting while allowing close viewing
  far: 15000, // Increased for large ocean LOD system
  position: new THREE.Vector3(0, 5, 5) // Start higher to see ocean better
}

const rendererConfig: RendererConfig = {
  antialias: true,
  shadows: true
}

const sceneConfig: SceneConfig = {
  backgroundColor: new THREE.Color(0x333333), // Slightly brighter background
  fog: new THREE.Fog(0x333333, 50, 200)
}

// Initialize the integrated app
const app = new IntegratedThreeJSApp(
  document.body,
  cameraConfig,
  rendererConfig,
  sceneConfig
)

// Make it available globally for debugging
;(window as any).threeJSApp = app
;(window as any).debugLandMeshes = () => app.getCollisionSystem().debugLandMeshes()
;(window as any).debugTerrainHeight = (x: number = 0, z: number = 0) => app.getCollisionSystem().debugTerrainHeight(x, z)
;(window as any).getTerrainHeight = (x: number = 0, z: number = 0) => app.getCollisionSystem().getTerrainHeight(x, z)
;(window as any).testTerrainFix = () => app.getCollisionSystem().testTerrainFix()

;(window as any).refreshCollisionMeshes = () => {
  console.log('🔄 Refreshing land meshes for collision...')
  if (app.getLandSystem()) {
    const landMeshes = app.getLandSystem()!.getLandMeshes()
    app.getCollisionSystem().registerLandMeshes(landMeshes)
    console.log(`✅ Refreshed ${landMeshes.length} land meshes for primitive collision`)
  } else {
    console.error('❌ Land system not available')
  }
}
;(window as any).checkCollisionMeshes = () => {
  console.log('🔍 CHECKING LAND MESH STATUS:')
  if (app.getLandSystem()) {
    const landMeshes = app.getLandSystem()!.getLandMeshes()
    console.log(`Found ${landMeshes.length} land meshes:`)
    landMeshes.forEach((mesh, index) => {
      console.log(`  ${index}: ${mesh.userData.id || 'unnamed'} (${mesh.userData.type || 'unknown'}) at (${mesh.position.x.toFixed(1)}, ${mesh.position.y.toFixed(1)}, ${mesh.position.z.toFixed(1)})`)
    })
  }
  
  const collisionSystem = app.getCollisionSystem()
  const landMeshInfos = collisionSystem.getLandMeshes()
  console.log(`CollisionSystem has ${landMeshInfos?.length || 0} registered land meshes`)
  app.getCollisionSystem().debugLandMeshes()
}

// HUD debug functions
;(window as any).toggleHUD = () => {
  app.getHUDSystem().toggle()
  console.log('🖥️ HUD toggled')
}
;(window as any).showHUD = () => {
  app.getHUDSystem().show()
  console.log('🖥️ HUD shown')
}
;(window as any).hideHUD = () => {
  app.getHUDSystem().hide()
  console.log('🖥️ HUD hidden')
}
;(window as any).testCollisionDisplacement = () => {
  console.log('🧪 TESTING COLLISION DISPLACEMENT:')
  ;(window as any).refreshCollisionMeshes()
  setTimeout(() => {
    ;(window as any).debugTerrainHeight(0, 0)
    ;(window as any).debugTerrainHeight(10, 10)
    ;(window as any).debugTerrainHeight(25, 25)
  }, 500)
}

// Register debug methods globally
;(window as any).testPlayerCollision = () => app.testPlayerCollision()
;(window as any).testFallbackGroundHeight = (x: number = 0, z: number = 0) => {
  const collisionSystem = app.getCollisionSystem()
  if (collisionSystem && collisionSystem.getGroundHeightFallback) {
    const height = collisionSystem.getGroundHeightFallback(x, z)
    console.log(`🔧 Fallback ground height at (${x}, ${z}): ${height.toFixed(2)}`)
    return height
  } else {
    console.error('❌ Collision system or fallback method not available')
    return -4.0
  }
}

// Console commands are now handled by the ConsoleCommands module
// Type help() in the console to see available commands

// Example automatic movement (commented out - use console commands instead)
// setTimeout(() => {
//   console.log('🎯 Example: Moving mesh to new position...')
//   // Use moveMesh(id, x, y, z) in console for manual control
//   // Example: moveMesh(0, 0, 15, 0) moves mesh 0 to position (0, 15, 0)
// }, 1000)

// Instructions moved to INSTRUCTIONS.md

// Export types for potential module usage
export { 
  IntegratedThreeJSApp, 
  DeviceType, 
  type InputMethod, 
  type CameraConfig,
  type AnimationConfig,
  type QualityPreset
}

// Export initialization function for titlescreen
export async function initializeGame(isNewGame: boolean = true, onProgress?: (text: string) => void, slot: number = 0): Promise<void> {
  console.log(`🎮 Initializing game (${isNewGame ? 'New Game' : 'Continue'})...`)

  // Keep gameplay inputs locked while systems are being created.
  app.setGameplayInputEnabled(false)
  
  // The app is already initialized as a singleton, just call init
  await app.init(onProgress)
  
  // START → a fresh journey; CONTINUE → the chosen save slot (docs/SAVE_SYSTEM.md)
  await app.applyBoot(isNewGame, slot, onProgress)
}

export function setGameplayInputEnabled(enabled: boolean): void {
  app.setGameplayInputEnabled(enabled)
}

// Configure logging for development
logger.setDevelopmentMode()

// Enable only specific modules for focused debugging
logger.enableModule(LogModule.PLAYER)
logger.enableModule(LogModule.CAMERA)
logger.enableModule(LogModule.INPUT)
// Enable collision debug logging temporarily to diagnose the issue
logger.enableModule(LogModule.COLLISION)