import * as THREE from 'three'
import { sceneLightUniforms, CHAR_SUN_UNIFORMS } from './SceneLighting'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { CollisionSystem } from './CollisionSystem'
import { CharacterAnimationSystem } from './CharacterAnimationSystem'
import { AnimationStateMachine, createNPCStateMachineConfig, AnimStateParams } from './AnimationStateMachine'
import { SHADERS } from '../shaderImports'
import { logger, LogModule } from './Logger'
import { SWIM_RULES, type WaterSystem } from './WaterSystem'

/** Ground snap probes from feet + one step, so NPCs never pop onto roofs or canopies above them. */
const NPC_STEP_PROBE = 0.7

// ============================================================================
// NPC TYPES
// ============================================================================

export type NPCClass = 'red' | 'green' | 'blue' | 'orange' | 'purple' | 'yellow' | 'white'

/**
 * Recruitable party members (Ember / Vesper / Sol) and the white save-point
 * Keeper. These never join battle or dialogue clusters, never flee, and can't
 * be engaged in battle.
 */
export const FRIENDLY_CLASSES: readonly NPCClass[] = ['orange', 'purple', 'yellow', 'white']
export function isFriendlyClass(c: NPCClass): boolean { return FRIENDLY_CLASSES.includes(c) }

/** Tint colours per class — blended with the mesh's base colour. */
const CLASS_TINTS: Record<NPCClass, THREE.Color> = {
  red:    new THREE.Color(0.95, 0.25, 0.2),
  green:  new THREE.Color(0.2, 0.9, 0.3),
  blue:   new THREE.Color(0.2, 0.35, 0.95),
  orange: new THREE.Color(1.0, 0.55, 0.12),
  purple: new THREE.Color(0.62, 0.3, 0.95),
  yellow: new THREE.Color(0.98, 0.85, 0.18),
  white:  new THREE.Color(1.0, 1.0, 1.0),
}

/** Friendly classes keep more of their tint so they read clearly against the crowd. */
const TINT_MIX: Partial<Record<NPCClass, number>> = { orange: 0.78, purple: 0.78, yellow: 0.75, white: 0.92 }

/** A mesh's untinted base colour blended toward a class tint (null = the Player's own look). */
export function tintedColor(base: THREE.Color, npcClass: NPCClass | null): THREE.Color {
  return npcClass ? base.clone().lerp(CLASS_TINTS[npcClass], TINT_MIX[npcClass] ?? 0.6) : base.clone()
}

/**
 * Re-tint a character body (player or NPC) to show another party member —
 * the field leader swap. The untinted base colour is remembered per mesh the
 * first time (`userData.bodyBase`); for the player that is its own colour.
 */
export function applyBodyLook(root: THREE.Object3D, npcClass: NPCClass | null): void {
  root.traverse(child => {
    const mat = (child as THREE.Mesh).material as THREE.ShaderMaterial | undefined
    const u = mat && (mat as THREE.ShaderMaterial).uniforms
    if (!u?.uModelColor) return
    if (!child.userData.bodyBase) child.userData.bodyBase = (u.uModelColor.value as THREE.Color).clone()
    u.uModelColor.value = tintedColor(child.userData.bodyBase as THREE.Color, npcClass)
  })
}

export interface NPCConfig {
  id: string
  npcClass: NPCClass
  position: THREE.Vector3
  rotation?: number
}

export interface NPCInstance {
  id: string
  npcClass: NPCClass
  model: THREE.Group
  stateMachine: AnimationStateMachine | null
  position: THREE.Vector3
  velocity: THREE.Vector3
  rotation: number
  state: NPCState
  animParams: AnimStateParams
}

export type NPCState = 'idle' | 'walking' | 'talking' | 'interacting' | 'dead'

// ============================================================================
// NPC SYSTEM — Simplified: single shader, colour via uniform, lean animations
// ============================================================================

export class NPCSystem {
  private scene: THREE.Scene
  private collisionSystem: CollisionSystem
  private charAnimSystem: CharacterAnimationSystem

  private npcs: Map<string, NPCInstance> = new Map()
  private cachedNPCList: NPCInstance[] | null = null
  private hostileNPCs: Set<string> = new Set()
  private interactionCooldowns: Map<string, number> = new Map()
  private defeatedNPCs: Set<string> = new Set()
  /**
   * Visual-only vertical easing per NPC: a stair tread snaps npc.position.y in
   * one frame; the model eases over it (critically damped) so the body glides
   * while foot IK plants the feet. Slopes (rise within the slope rate) pass through.
   */
  private stepSmooth = new Map<string, { x: number; y: number; z: number; off: number; vel: number }>()

  private gltfLoader = new GLTFLoader()
  private sourceModel: THREE.Group | null = null

  // Shared shader source (same as player)
  private vertexShader = ''
  private fragmentShader = ''

  constructor(scene: THREE.Scene, collisionSystem: CollisionSystem, charAnimSystem: CharacterAnimationSystem) {
    this.scene = scene
    this.collisionSystem = collisionSystem
    this.charAnimSystem = charAnimSystem
  }

  // --------------------------------------------------------------------------
  // INIT
  // --------------------------------------------------------------------------

  async initialize(): Promise<void> {
    this.vertexShader = SHADERS['src/shaders/default-character-vertex.glsl']
    this.fragmentShader = SHADERS['src/shaders/default-character-fragment.glsl']
    await this.loadTemplate()
    logger.info(LogModule.SYSTEM, 'NPCSystem initialized')
  }

  private loadTemplate(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.load(
        '/models/characters/Ideal_Low_Poly_Male_01.glb',
        (gltf) => { this.sourceModel = gltf.scene; resolve() },
        undefined,
        (err) => { logger.error(LogModule.SYSTEM, 'NPC template load failed', err); reject(err) },
      )
    })
  }

  // --------------------------------------------------------------------------
  // CLONE — same mesh, same shader, different uModelColor per class
  // --------------------------------------------------------------------------

  private cloneModel(npcClass: NPCClass): THREE.Group {
    if (!this.sourceModel) throw new Error('NPC template not loaded')

    const clone = this.sourceModel.clone(true)

    // Rebuild skeleton on cloned SkinnedMeshes ---------------------
    const sourceSkinned: THREE.SkinnedMesh[] = []
    this.sourceModel.traverse(c => { if ((c as THREE.SkinnedMesh).isSkinnedMesh) sourceSkinned.push(c as THREE.SkinnedMesh) })

    const cloneSkinned: THREE.SkinnedMesh[] = []
    clone.traverse(c => { if ((c as THREE.SkinnedMesh).isSkinnedMesh) cloneSkinned.push(c as THREE.SkinnedMesh) })

    const boneMap = new Map<string, THREE.Bone>()
    clone.traverse(c => { if ((c as THREE.Bone).isBone) boneMap.set(c.name, c as THREE.Bone) })

    for (let i = 0; i < cloneSkinned.length; i++) {
      const src = sourceSkinned[i]
      const cln = cloneSkinned[i]
      const bones: THREE.Bone[] = []
      const inverses: THREE.Matrix4[] = []
      for (let b = 0; b < src.skeleton.bones.length; b++) {
        const found = boneMap.get(src.skeleton.bones[b].name)
        if (found) { bones.push(found); inverses.push(src.skeleton.boneInverses[b].clone()) }
      }
      if (bones.length) cln.bind(new THREE.Skeleton(bones, inverses), src.bindMatrix.clone())
    }

    // Apply tinted shader material (same shader, different uModelColor) ----
    const tint = CLASS_TINTS[npcClass]
    clone.traverse(child => {
      if (!(child instanceof THREE.Mesh)) return
      const orig = child.material as THREE.Material
      let base = new THREE.Color(0xcccccc)
      if (orig instanceof THREE.MeshStandardMaterial) {
        base = orig.color.clone().lerp(new THREE.Color(1, 1, 1), 0.45)
      }
      // Blend base colour toward class tint (base kept for the leader body swap)
      const modelColor = base.clone().lerp(tint, TINT_MIX[npcClass] ?? 0.6)
      child.userData.bodyBase = base.clone()

      child.material = new THREE.ShaderMaterial({
        uniforms: {
          ...THREE.UniformsLib.lights,
          ...sceneLightUniforms(),
          uLightIsSun:      { value: 1.0 },
          uModelColor:      { value: modelColor },
          // Primary light = the sun, shared (main.ts updateSunPosition)
          uLightDir:        CHAR_SUN_UNIFORMS.uLightDir,
          uLightColor:      CHAR_SUN_UNIFORMS.uLightColor,
          uLightIntensity:  CHAR_SUN_UNIFORMS.uLightIntensity,
          uLight2Dir:       { value: new THREE.Vector3(-0.4, 0.3, -0.6).normalize() },
          uLight2Color:     { value: new THREE.Color(0.6, 0.7, 1.0) },
          uLight2Intensity: { value: 0.0 },
          uAmbient:         { value: 0.55 },
          uBrightBoost:     { value: npcClass === 'white' ? 0.55 : 0.18 },
          uBands:           { value: 3.0 },
          uRimColor:        { value: new THREE.Color(1.0, 1.0, 1.0) },
          uRimStrength:     { value: npcClass === 'white' ? 1.2 : 0.45 },
          uRimPower:        { value: 2.5 },
          uSpecStrength:    { value: 0.15 },
          uSpecPower:       { value: 32.0 },
          uOutlineWidth:    { value: 0.38 },
          uOutlineColor:    { value: new THREE.Color(0.08, 0.06, 0.12) },
        },
        vertexShader: this.vertexShader,
        fragmentShader: this.fragmentShader,
        side: THREE.DoubleSide,
        lights: true,
      })
      child.castShadow = true
      child.receiveShadow = true
      child.castShadow = true
      child.receiveShadow = true
    })

    return clone
  }

  // --------------------------------------------------------------------------
  // SPAWN / DESPAWN
  // --------------------------------------------------------------------------

  async spawn(config: NPCConfig, preloadClips: string[] = []): Promise<NPCInstance> {
    const model = this.cloneModel(config.npcClass)

    // Scale to ~1.8 m (same capsule height as player)
    const bbox = new THREE.Box3().setFromObject(model)
    const h = bbox.max.y - bbox.min.y
    if (h > 0) model.scale.setScalar(1.8 / h)

    model.position.copy(config.position)
    if (config.rotation !== undefined) model.rotation.y = config.rotation
    model.name = `NPC_${config.id}`

    this.scene.add(model)

    const animParams: AnimStateParams = {
      speed: 0, isGrounded: true, isJumping: false, isFalling: false,
      isRunning: false, isSprinting: false, isAttacking: false, isDead: false,
      movementX: 0, movementZ: 0,
    }

    const npc: NPCInstance = {
      id: config.id, npcClass: config.npcClass, model,
      stateMachine: null,
      position: config.position.clone(), velocity: new THREE.Vector3(),
      rotation: config.rotation ?? 0, state: 'idle', animParams,
    }

    this.npcs.set(config.id, npc)
    this.cachedNPCList = null

    // Animation — register, load only the 3 clips the NPC FSM uses, start idle
    try {
      await this.charAnimSystem.registerCharacter(
        { id: config.id, model, animationSetId: 'quaternius-universal', defaultCrossfadeDuration: 0.3 },
        false, // don't preload all 45 clips
      )
      await this.charAnimSystem.loadSpecificClips(config.id, ['idle', 'walk', 'talking', 'death', 'swim', 'swim_idle', ...preloadClips])
      this.charAnimSystem.play(config.id, 'idle')

      const fsm = new AnimationStateMachine(this.charAnimSystem)
      fsm.configure(createNPCStateMachineConfig(config.id, () => npc.animParams))
      npc.stateMachine = fsm
    } catch (err) {
      logger.warn(LogModule.SYSTEM, `Anim setup skipped for ${config.id}: ${err}`)
    }

    return npc
  }

  despawn(id: string): void {
    const npc = this.npcs.get(id)
    if (!npc) return
    this.scene.remove(npc.model)
    this.charAnimSystem.unregisterCharacter(id)
    this.stepSmooth.delete(id)
    this.npcs.delete(id)
    this.cachedNPCList = null
    this.hostileNPCs.delete(id)
    this.interactionCooldowns.delete(id)
    this.defeatedNPCs.delete(id)
  }

  // --------------------------------------------------------------------------
  // BATCH SPAWN
  // --------------------------------------------------------------------------

  async spawnCrowd(count: number = 10, radius: number = 40): Promise<void> {
    const classes: NPCClass[] = ['red', 'green', 'blue']
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4
      const dist  = 8 + Math.random() * (radius - 8)
      const x = Math.cos(angle) * dist
      const z = Math.sin(angle) * dist
      const y = this.collisionSystem.getGroundHeight(x, z)
      await this.spawn({
        id: `npc-${i}`,
        npcClass: classes[i % 3],
        position: new THREE.Vector3(x, y > -Infinity ? y : 0, z),
        rotation: Math.random() * Math.PI * 2,
      })
    }
    logger.info(LogModule.SYSTEM, `NPC crowd: ${count} spawned`)
  }

  // --------------------------------------------------------------------------
  // UPDATE — same ground-snap approach as PlayerController
  // --------------------------------------------------------------------------

  // --------------------------------------------------------------------------
  // WATER — NPCs float and swim by the same rules as the player (SWIM_RULES)
  // --------------------------------------------------------------------------

  private water: WaterSystem | null = null
  private swim = new Map<string, { swimming: boolean; clock: number; y: number }>()

  setWaterSystem(water: WaterSystem): void { this.water = water }

  isSwimming(id: string): boolean { return this.swim.get(id)?.swimming ?? false }

  /**
   * Enter / leave the swimming state with the player's hysteresis (depth of
   * mean surface over the seabed) and, while swimming, float the feet at
   * surface + bob − floatDepth. Returns true while swimming. The AI snaps to the
   * implicit ocean floor when it moves an NPC; the stored swim height wins.
   */
  private updateWater(npc: NPCInstance, dt: number): boolean {
    if (!this.water) return false
    let st = this.swim.get(npc.id)
    // Idle NPCs on land can't wade into water — skip the probes (cheap for ~50 NPCs).
    if (!st?.swimming && npc.animParams.speed <= 0.1) return false
    const { x, z } = npc.position
    const w = this.water.sample(x, z)
    if (!w) {
      if (st?.swimming) this.leaveWater(npc, st)
      return false
    }
    if (!st) { st = { swimming: false, clock: Math.random() * 10, y: npc.position.y }; this.swim.set(npc.id, st) }
    const seabed = this.collisionSystem.getSeabedHeight(x, z, Math.max(npc.position.y, w.meanY) + 2)
    const depth = w.meanY - seabed
    if (st.swimming) {
      if (depth < SWIM_RULES.exitDepth) { this.leaveWater(npc, st); return false }
    } else if (depth > SWIM_RULES.enterDepth && npc.position.y < w.meanY + 0.3) {
      st.swimming = true
      st.y = npc.position.y
    } else {
      return false
    }
    st.clock += dt
    const moving = npc.animParams.speed > 0.4
    const bob = moving ? 0 : this.water.bobOffset(st.clock)
    const target = w.surfaceY + bob - SWIM_RULES.floatDepth
    st.y += (target - st.y) * (1 - Math.exp(-6 * dt))
    npc.position.y = st.y
    return true
  }

  private leaveWater(npc: NPCInstance, st: { swimming: boolean }): void {
    st.swimming = false
    const gH = this.collisionSystem.getGroundHeight(npc.position.x, npc.position.z, npc.position.y + 2)
    if (gH > -Infinity) npc.position.y = gH
  }

  update(deltaTime: number): void {
    for (const npc of this.npcs.values()) {
      const defeated = this.defeatedNPCs.has(npc.id)
      const swimming = !defeated && this.updateWater(npc, deltaTime)
      npc.animParams.isSwimming = swimming

      if (npc.stateMachine) {
        npc.stateMachine.setParams(npc.animParams)
        npc.stateMachine.update(deltaTime)
      }

      if (defeated) {
        npc.model.position.copy(npc.position)
        npc.model.rotation.y = npc.rotation
        continue
      }

      // Ground snap only while moving on land (same getGroundHeight as player)
      if (!swimming && npc.animParams.speed > 0.1) {
        const gH = this.collisionSystem.getGroundHeight(npc.position.x, npc.position.z, npc.position.y + NPC_STEP_PROBE)
        if (gH > -Infinity) npc.position.y = gH
      }

      npc.model.position.copy(npc.position)
      npc.model.position.y += this.smoothStep(npc, swimming, deltaTime)
      npc.model.rotation.y = npc.rotation
    }
  }

  private smoothStep(npc: NPCInstance, swimming: boolean, dt: number): number {
    const p = npc.position
    let st = this.stepSmooth.get(npc.id)
    if (!st) { st = { x: p.x, y: p.y, z: p.z, off: 0, vel: 0 }; this.stepSmooth.set(npc.id, st) }
    const dy = p.y - st.y
    const h = Math.hypot(p.x - st.x, p.z - st.z)
    if (swimming || h > 1.5 || Math.abs(dy) > 0.6) {
      st.off = 0; st.vel = 0 // teleport / water: no easing
    } else if (Math.abs(dy) > h * 0.8 + 0.04) {
      st.off -= dy // discontinuity (step): keep the body where it was
    }
    st.x = p.x; st.y = p.y; st.z = p.z
    const omega = 2 / 0.1
    const e = Math.exp(-omega * dt)
    const t = (st.vel + omega * st.off) * dt
    st.vel = (st.vel - omega * t) * e
    st.off = THREE.MathUtils.clamp((st.off + t) * e, -0.6, 0.6)
    return st.off
  }

  // --------------------------------------------------------------------------
  // ACCESSORS
  // --------------------------------------------------------------------------

  getNPC(id: string): NPCInstance | undefined { return this.npcs.get(id) }

  /**
   * A standalone, scaled (1.8 m) clone for UI previews (PARTY card turntable).
   * `look` = an NPC class tint, or null for the Player's own colours.
   */
  createPreviewModel(look: NPCClass | null): THREE.Group | null {
    if (!this.sourceModel) return null
    const model = this.cloneModel(look ?? 'white')
    if (!look) {
      applyBodyLook(model, null)
      model.traverse(c => {
        const u = ((c as THREE.Mesh).material as THREE.ShaderMaterial | undefined)?.uniforms
        if (u?.uBrightBoost) u.uBrightBoost.value = 0.18
        if (u?.uRimStrength) u.uRimStrength.value = 0.45
      })
    }
    model.traverse(c => { c.castShadow = false; c.receiveShadow = false; c.frustumCulled = false })
    const bbox = new THREE.Box3().setFromObject(model)
    const h = bbox.max.y - bbox.min.y
    if (h > 0) model.scale.setScalar(1.8 / h)
    return model
  }

  /** Recruitable / party NPC — excluded from battles, clusters and fleeing. */
  isFriendly(id: string): boolean {
    const npc = this.npcs.get(id)
    return !!npc && isFriendlyClass(npc.npcClass)
  }

  setHostile(id: string, hostile: boolean = true): void {
    if (hostile) {
      this.hostileNPCs.add(id)
      return
    }
    this.hostileNPCs.delete(id)
  }

  isHostile(id: string): boolean {
    return this.hostileNPCs.has(id)
  }

  defeatNPC(id: string): void {
    const npc = this.npcs.get(id)
    if (!npc || this.defeatedNPCs.has(id)) return

    this.defeatedNPCs.add(id)
    this.cachedNPCList = null
    this.hostileNPCs.delete(id)
    this.interactionCooldowns.delete(id)

    npc.velocity.set(0, 0, 0)
    npc.state = 'dead'
    npc.animParams.speed = 0
    npc.animParams.isRunning = false
    npc.animParams.isAttacking = false
    npc.animParams.isDead = true
    npc.animParams.movementX = 0
    npc.animParams.movementZ = 0
    npc.model.position.copy(npc.position)
    npc.model.rotation.y = npc.rotation
    npc.stateMachine?.setEnabled(false)

    try {
      this.charAnimSystem.crossfadeTo(id, 'death', 0.2)
      logger.info(LogModule.SYSTEM, `NPC "${id}" defeated: death animation triggered and position locked`)
    } catch (error) {
      logger.warn(LogModule.SYSTEM, `Death animation failed for ${id}: ${error}`)
    }
  }

  isDefeated(id: string): boolean {
    return this.defeatedNPCs.has(id)
  }

  setInteractionCooldown(id: string, durationMs: number): void {
    this.interactionCooldowns.set(id, performance.now() + durationMs)
  }

  isInteractionOnCooldown(id: string): boolean {
    const expiresAt = this.interactionCooldowns.get(id)
    if (expiresAt === undefined) return false
    if (expiresAt <= performance.now()) {
      this.interactionCooldowns.delete(id)
      return false
    }
    return true
  }

  getAllNPCs(): NPCInstance[] {
    if (!this.cachedNPCList) {
      this.cachedNPCList = Array.from(this.npcs.values()).filter(npc => !this.defeatedNPCs.has(npc.id))
    }
    return this.cachedNPCList
  }

  getNPCsByClass(cls: NPCClass): NPCInstance[] {
    return this.getAllNPCs().filter(n => n.npcClass === cls)
  }

  getNPCsInRadius(center: THREE.Vector3, radius: number): NPCInstance[] {
    const r2 = radius * radius
    return this.getAllNPCs().filter(n => n.position.distanceToSquared(center) <= r2)
  }

  getCount(): number { return this.npcs.size }
}
