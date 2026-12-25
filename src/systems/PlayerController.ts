import { moveSpeedScale } from './GamepadLook'
import * as THREE from 'three'
import { CollisionSystem, CollisionVolume, CollidableObject } from './CollisionSystem'
import { CameraManager } from './CameraManager'
import { logger, LogModule } from './Logger'
import { traceInputCommand, type InputTraceSource } from './InputTrace'
import { ObjectLoader } from './ObjectLoader'
import type { DialogueManager } from './DialogueSystem'
import type { BattleSystem } from './BattleSystem'
import type { GamepadPlayerInput } from './InputSystem'
import type { NPCSystem } from './NPCSystem'
import type { ObjectManager } from './ObjectManager'
import type { ClimbSystem } from './ClimbSystem'
import type { SoundSystem } from './SoundSystem'
import { SWIM_RULES, type WaterSystem } from './WaterSystem'

// ============================================================================
// PLAYER CONFIGURATION
// ============================================================================

export interface PlayerConfig {
  // Physical properties
  height: number
  radius: number
  mass: number
  
  // Movement properties
  walkSpeed: number
  runSpeed: number
  sprintSpeed: number
  jumpForce: number
  gravity: number
  
  // Physics properties
  groundCheckDistance: number
  friction: number
  airResistance: number

  // Swimming / floating
  swimSpeed: number
  swimFastSpeed: number
  /** Water depth (mean surface − terrain) needed to start swimming. */
  swimEnterDepth: number
  /** Below this depth the player stands up and wades out (hysteresis). */
  swimExitDepth: number
  /** How far the feet hang below the surface while floating. */
  swimFloatDepth: number
  /** Spring stiffness pulling the body to the float height. */
  buoyancy: number

  // Wall blocking / push
  /** Rise/run above which terrain ahead counts as a wall (1.2 ≈ 50°). */
  maxWalkableSlope: number
  /** Any rise above this within the probe distance is a wall. */
  maxStepHeight: number
  /** dot(moveDir, intoWall) needed to play the push animation. */
  pushMinFacing: number
}

export interface PlayerState {
  position: THREE.Vector3
  velocity: THREE.Vector3
  onGround: boolean
  canJump: boolean
  isMoving: boolean
  isRunning: boolean
  isSprinting: boolean
  isSwimming: boolean
  isPushing: boolean
}

export interface PlayerInput {
  forward: boolean
  backward: boolean
  left: boolean
  right: boolean
  jump: boolean
  confirm: boolean  // J key — contextual confirm (talk / select) without jumping
  attack: boolean
  run: boolean
  // Analog input for gamepad (0-1 values)
  analogMovement?: THREE.Vector2
  analogCamera?: THREE.Vector2
}

// ============================================================================
// PLAYER CONTROLLER
// ============================================================================

export class PlayerController {
  // Core systems
  private scene: THREE.Scene
  private collisionSystem: CollisionSystem
  private cameraManager: CameraManager
  private landUniforms?: { [key: string]: { value: any } }
  private soundSystem: SoundSystem | null = null
  
  // Configuration
  private config: PlayerConfig
  
  // State
  private state: PlayerState
  private input: PlayerInput
  
  // Visual representation
  private mesh!: THREE.Mesh
  private debugWireframe: THREE.Object3D | null = null
  private isDebugVisible: boolean = false
  private meshGroundOffset: number = 0 // Runtime-adjustable Y offset for mesh placement (positive = move mesh down)
  private _debugFrameCount: number = 0 // Counter for periodic debug logging

  // Sprint state — timer tracks continuous run duration; resets when run stops
  private sprintTimer: number = 0
  private readonly SPRINT_THRESHOLD = 3.0  // seconds before run→sprint transition

  // Footstep timing
  private footstepTimer: number = 0
  private stepListener: (() => void) | null = null

  // Water / swimming
  private waterSystem: WaterSystem | null = null
  private swimClock: number = 0
  /**
   * Visual-only vertical offset (mesh + camera) that absorbs discontinuous
   * capsule moves — step-ups, snap-downs, push-outs off tread edges — and eases
   * back to 0 with a critically damped spring, so stairs read as a smooth ramp.
   */
  private stepSmoothOffset: number = 0
  private stepSmoothVel: number = 0
  /** Spring time for stepSmoothOffset (s). */
  public stepSmoothTime: number = 0.1
  /** Seconds since the capsule last touched ground (0 while grounded). */
  private airTime: number = 0
  /** Seconds since the last real launch (jump spot / climb). */
  private sinceLaunch: number = Infinity
  /** Seconds the capsule has been continuously grounded (auto-jump cooldown). */
  private groundedTime: number = 0
  /** Active jump-spot arc: horizontal velocity held until landing (launchTo). */
  private jumpFlight: { vx: number; vz: number } | null = null
  /** Coyote time: locomotion still counts as grounded for this long after leaving the ground. */
  public groundGraceTime: number = 0.12
  /** Extra snap-down reach on top of maxStepHeight (m), plus the slope term per frame. */
  public snapDistanceExtra: number = 0.1
  /** Last ground surface under the capsule (world path; up on the heightmap path). */
  private groundNormal = new THREE.Vector3(0, 1, 0)
  private groundKind: string = 'terrain'
  private readonly _camPos = new THREE.Vector3()

  // Wall push — normal points out of the wall (XZ only)
  private wallNormal = new THREE.Vector3()
  private pushTimer: number = 0
  private readonly PUSH_ENGAGE_TIME = 0.05

  // Pose cycling
  private currentPoseIndex: number = -1 // -1 = rest pose
  private restPoseQuaternions: Map<string, THREE.Quaternion> = new Map()
  private posesInitialized: boolean = false

  // Ready promise — resolves once the player model is loaded
  private _readyResolve!: () => void
  public readonly ready: Promise<void> = new Promise(resolve => { this._readyResolve = resolve })
  
  // Collision
  private collisionVolume!: CollisionVolume
  private _tempNewPosition: THREE.Vector3 = new THREE.Vector3()
  

  // Dialogue manager (optional — set after construction for contextual action)
  private dialogueManager: DialogueManager | null = null
  private battleManager: BattleSystem | null = null
  private pickupManager: { handleActionButton(source: InputTraceSource): boolean } | null = null
  private jumpManager: { handleActionButton(source: InputTraceSource): boolean } | null = null
  // Guard to prevent repeated action triggers while button is held
  private actionConsumedThisPress: boolean = false
  private attackConsumedThisPress: boolean = false
  private climbConsumedThisPress: boolean = false
  /** Seconds the player has been pushing toward a climbable ledge. */
  private climbHoldTimer = 0
  private readonly AUTO_CLIMB_HOLD_TIME = 0.15
  private contextInputBlocker: (() => boolean) | null = null
  // Climb system (optional — set after construction)
  private climbSystem: ClimbSystem | null = null
  // Climb hint text shown near the top of screen
  private climbHintEl: HTMLDivElement | null = null
  // Mobile virtual action press state
  private virtualJumpPressed: boolean = false
  private virtualAttackPressed: boolean = false
  private forcedFacingTarget: THREE.Vector3 | null = null
  /** True while a field cast animation plays — movement input is ignored. */
  private castLock = false
  
  // Input handling
  private keyStates: Map<string, boolean> = new Map()
  private boundKeyDown: (event: KeyboardEvent) => void
  private boundKeyUp: (event: KeyboardEvent) => void
  
  // Touch input handling
  private touchState: {
    activeTouches: Map<number, { x: number, y: number, startX: number, startY: number, prevX: number, prevY: number }>
    activeLookTouch: number | null
    runTouch: number | null // Double-tap + hold in navigate curtain = walk (run is the default)
    lastTapTime: number
    lastTapX: number
    lastTapY: number
    lastMovementDelta: THREE.Vector2
    lastLookDelta: THREE.Vector2
    movementDirection: THREE.Vector2 // Continuous movement direction from touch position
  } = {
    activeTouches: new Map(),
    activeLookTouch: null,
    runTouch: null,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    lastMovementDelta: new THREE.Vector2(),
    lastLookDelta: new THREE.Vector2(),
    movementDirection: new THREE.Vector2() // For continuous movement based on touch position
  }
  private boundTouchStart: (event: TouchEvent) => void
  private boundTouchMove: (event: TouchEvent) => void
  private boundTouchEnd: (event: TouchEvent) => void
  private boundTouchCancel: (event: TouchEvent) => void
  private touchRaycaster: THREE.Raycaster = new THREE.Raycaster()
  private navigationTarget: THREE.Vector3 | null = null
  private touchTapCandidates: Map<number, {
    startX: number
    startY: number
    startTime: number
    moved: boolean
  }> = new Map()
  private touchZoneById: Map<number, 'navigate' | 'look'> = new Map()
  private touchCameraVelocity = new THREE.Vector2(0, 0)
  private navigationMarker: THREE.Mesh | null = null
  // Which entity (NPC or managed object) we're auto-navigating toward, or null for terrain taps
  private navigationTargetEntity: { type: 'npc'; id: string } | { type: 'object'; id: string } | null = null
  // External system references for entity-aware tap detection
  private npcSystem: NPCSystem | null = null
  private objectManager: ObjectManager | null = null
  
  // Gamepad input
  private gamepadInput: {
    movement: THREE.Vector2
    camera: THREE.Vector2
    jump: boolean
    run: boolean
    action: boolean
    menu: boolean
  } = {
    movement: new THREE.Vector2(),
    camera: new THREE.Vector2(),
    jump: false,
    run: false,
    action: false,
    menu: false
  }
  
  constructor(
    scene: THREE.Scene,
    collisionSystem: CollisionSystem,
    cameraManager: CameraManager,
    landUniforms?: { [key: string]: { value: any } },
    config?: Partial<PlayerConfig>
  ) {
    this.scene = scene
    this.collisionSystem = collisionSystem
    this.cameraManager = cameraManager
    this.landUniforms = landUniforms
    
    // Initialize configuration
    this.config = {
      height: 1.8,
      radius: 0.5,
      mass: 70,
      walkSpeed: 1.4,   // m/s — matches UAL walk animation cycle
      runSpeed: 5.0,    // m/s — matches UAL run animation cycle
      sprintSpeed: 8.5, // m/s — matches UAL Sprint_Loop animation cycle
      jumpForce: 8.0,
      gravity: 20.0,
      groundCheckDistance: 0.3,  // Distance below feet to check for ground
      friction: 0.8,
      airResistance: 0.95,
      swimSpeed: 2.4,
      swimFastSpeed: 4.0,
      swimEnterDepth: SWIM_RULES.enterDepth,
      swimExitDepth: SWIM_RULES.exitDepth,
      swimFloatDepth: SWIM_RULES.floatDepth,
      buoyancy: 6.0,
      maxWalkableSlope: 1.2,
      maxStepHeight: 0.7,
      pushMinFacing: 0.7,
      ...config
    }
    
    // Initialize state – place capsule center so feet touch the ground plane at Y=0.
    // height/2 puts the capsule bottom at Y=0 (ground).  Start grounded to
    // avoid the initial "fall" animation.
    this.state = {
      position: new THREE.Vector3(0, this.config.height / 2, 0),
      velocity: new THREE.Vector3(),
      onGround: true,
      canJump: true,
      isMoving: false,
      isRunning: false,
      isSprinting: false,
      isSwimming: false,
      isPushing: false
    }
    
    // Initialize input
    this.input = {
      forward: false,
      backward: false,
      left: false,
      right: false,
      jump: false,
      confirm: false,
      attack: false,
      run: false
    }
    
    // Bind input handlers
    this.boundKeyDown = this.handleKeyDown.bind(this)
    this.boundKeyUp = this.handleKeyUp.bind(this)

    // Reset all keys when the window loses focus so nothing stays "stuck"
    window.addEventListener('blur', () => {
      this.keyStates.clear()
      this.updateInputState()
    })
    this.boundTouchStart = this.handleTouchStart.bind(this)
    this.boundTouchMove = this.handleTouchMove.bind(this)
    this.boundTouchEnd = this.handleTouchEnd.bind(this)
    this.boundTouchCancel = this.handleTouchCancel.bind(this)
    
    // Initialize player (async, but don't await to avoid blocking constructor)
    this.initializePlayer().then(() => {
      this.registerWithCollisionSystem()
      this._readyResolve()
      logger.info(LogModule.PLAYER, 'PlayerController fully initialized')
    }).catch(error => {
      this._readyResolve() // resolve even on failure so waiters don't hang
      logger.error(LogModule.PLAYER, 'PlayerController initialization failed:', error)
    })
    
    this.setupInputHandlers()
    
    logger.info(LogModule.PLAYER, 'PlayerController initialized (loading player model...)')
  }

  // ============================================================================
  // INITIALIZATION
  // ============================================================================

  private async initializePlayer(): Promise<void> {
    try {
      // Load player model from GLB file with default-character shader
      const playerModel = await ObjectLoader.loadGLTFModel(
        '/models/characters/Ideal_Low_Poly_Male_01.glb',
        'player-character',
        [0, 0, 0],
        [0, 0, 0],
        [1, 1, 1],
        true, // Use custom shader for player (default-character)
        this.landUniforms // Pass land lighting uniforms
      )
      
      // Configure the model
      playerModel.name = 'PlayerMesh'
      
      // Compute bounding box for scaling reference
      // NOTE: Box3.setFromObject uses raw geometry (bind pose), NOT skinned positions.
      // For skinned meshes, don't use bbox.min.y as foot offset — it won't match
      // the animated pose. Instead, rely on animations placing feet at y=0 relative
      // to the skeleton root, and place the mesh origin at capsuleBottom.
      const bbox = new THREE.Box3().setFromObject(playerModel)
      const actualHeight = bbox.max.y - bbox.min.y
      
      // Scale model so it matches the configured capsule height
      const scale = this.config.height / actualHeight
      playerModel.scale.setScalar(scale)
      
      logger.info(LogModule.PLAYER, `Model bbox: height=${actualHeight.toFixed(2)}, scale=${scale.toFixed(3)}, bboxMinY=${bbox.min.y.toFixed(3)}, bboxMaxY=${bbox.max.y.toFixed(3)}`)
      
      // Enable shadows for all meshes in the model
      playerModel.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true
          child.receiveShadow = true
        }
      })
      
      this.mesh = playerModel as any // Type cast for compatibility
      this.mesh.position.copy(this.state.position)
      // Model is already added to scene by ObjectLoader, just update position
      
      // Register mesh with camera manager for visibility control
      this.cameraManager.registerPlayerMesh(this.mesh)
      
      logger.info(LogModule.PLAYER, 'Player model loaded successfully')
    } catch (error) {
      logger.error(LogModule.PLAYER, 'Failed to load player model, using fallback', error)
      // Fallback to generated mesh
      this.createFallbackPlayerMesh()
    }
    
    // Create collision volume
    this.collisionVolume = {
      type: 'capsule',
      position: this.state.position.clone(),
      rotation: new THREE.Euler(),
      dimensions: new THREE.Vector3(
        this.config.radius,
        this.config.height,
        0
      )
    }
    
    // Create debug wireframe
    this.createDebugWireframe()
  }

  private createFallbackPlayerMesh(): void {
    // Original generated mesh code as fallback
    const playerGroup = new THREE.Group()
    playerGroup.name = 'PlayerMesh'
    
    // Create body (capsule-like shape)
    const bodyGeometry = new THREE.CylinderGeometry(
      this.config.radius,
      this.config.radius,
      this.config.height * 0.7,
      8
    )
    
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0x4a90e2,
      emissive: 0x2a5080,
      emissiveIntensity: 0.3,
      roughness: 0.7,
      metalness: 0.3
    })
    
    const bodyMesh = new THREE.Mesh(bodyGeometry, bodyMaterial)
    bodyMesh.position.y = -this.config.height * 0.15
    bodyMesh.castShadow = true
    bodyMesh.receiveShadow = true
    playerGroup.add(bodyMesh)
    
    // Create head (sphere)
    const headGeometry = new THREE.SphereGeometry(this.config.radius * 0.8, 8, 8)
    const headMaterial = new THREE.MeshStandardMaterial({
      color: 0xffcc99,
      emissive: 0xaa8866,
      emissiveIntensity: 0.2,
      roughness: 0.8,
      metalness: 0.1
    })
    
    const headMesh = new THREE.Mesh(headGeometry, headMaterial)
    headMesh.position.y = this.config.height * 0.4
    headMesh.castShadow = true
    headMesh.receiveShadow = true
    playerGroup.add(headMesh)
    
    // Add eyes
    const eyeGeometry = new THREE.SphereGeometry(0.08, 4, 4)
    const eyeMaterial = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: 0x333333
    })
    
    const leftEye = new THREE.Mesh(eyeGeometry, eyeMaterial)
    leftEye.position.set(-0.15, this.config.height * 0.42, this.config.radius * 0.6)
    playerGroup.add(leftEye)
    
    const rightEye = new THREE.Mesh(eyeGeometry, eyeMaterial)
    rightEye.position.set(0.15, this.config.height * 0.42, this.config.radius * 0.6)
    playerGroup.add(rightEye)
    
    this.mesh = playerGroup as any
    this.mesh.position.copy(this.state.position)
    this.scene.add(this.mesh)
    
    // Register mesh with camera manager
    this.cameraManager.registerPlayerMesh(this.mesh)
  }

  private createDebugWireframe(): void {
    this.debugWireframe = this.collisionSystem.createDebugWireframe(this.collisionVolume, 0x00ff00)
    this.debugWireframe.position.copy(this.state.position)
    this.debugWireframe.visible = false
    this.scene.add(this.debugWireframe)
  }

  private registerWithCollisionSystem(): void {
    const collidableObject: CollidableObject = {
      id: 'player',
      mesh: this.mesh,
      collisionVolume: this.collisionVolume,
      isStatic: false
    }
    
    this.collisionSystem.registerObject(collidableObject)
    
    logger.info(LogModule.PLAYER, `Player registered with collision system at position (${this.state.position.x.toFixed(2)}, ${this.state.position.y.toFixed(2)}, ${this.state.position.z.toFixed(2)})`)
  }

  private setupInputHandlers(): void {
    // Keyboard input
    document.addEventListener('keydown', this.boundKeyDown)
    document.addEventListener('keyup', this.boundKeyUp)
    
    // Touch input for mobile
    const canvas = this.scene.parent?.userData?.canvas || document.body
    canvas.addEventListener('touchstart', this.boundTouchStart, { passive: false })
    canvas.addEventListener('touchmove', this.boundTouchMove, { passive: false })
    canvas.addEventListener('touchend', this.boundTouchEnd, { passive: false })
    canvas.addEventListener('touchcancel', this.boundTouchCancel, { passive: false })
  }

  // ============================================================================
  // INPUT HANDLING
  // ============================================================================

  private handleKeyDown(event: KeyboardEvent): void {
    // Reclaim keyboard focus from any debug GUI element (lil-gui number inputs /
    // folder buttons steal focus after being clicked, intercepting game keys).
    const ae = document.activeElement
    if (ae instanceof HTMLElement && ae.closest('.lil-gui')) {
      ae.blur()
    }

    // Prevent default for game keys
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'KeyX', 'KeyZ', 'ShiftLeft', 'ShiftRight'].includes(event.code)) {
      event.preventDefault()
    }

    this.keyStates.set(event.code, true)
    this.updateInputState()
    
    logger.debug(LogModule.PLAYER, `Key pressed: ${event.code}`)
  }

  private handleKeyUp(event: KeyboardEvent): void {
    this.keyStates.set(event.code, false)
    this.updateInputState()
    
    logger.debug(LogModule.PLAYER, `Key released: ${event.code}`)
  }

  private updateInputState(): void {
    // Keyboard input
    const keyForward = this.keyStates.get('KeyW') || false
    const keyBackward = this.keyStates.get('KeyS') || false
    const keyLeft = this.keyStates.get('KeyA') || false
    const keyRight = this.keyStates.get('KeyD') || false
    // J I K L mirror gamepad X Y A B: K = confirm/talk, L = fight.
    const keyConfirm = this.keyStates.get('KeyK') || false
    const keyAttack = this.keyStates.get('KeyL') || false
    // Running is the default; Shift (L3 / double-tap-hold on touch) is held to WALK.
    const keyWalk = (this.keyStates.get('ShiftLeft') || this.keyStates.get('ShiftRight')) || false


    // (WASD debug logging removed to avoid per-frame console.log overhead)
    
    // Touch movement is tap-to-navigate (handled separately), not virtual joystick.
    const touchForward = false
    const touchBackward = false
    const touchLeft = false
    const touchRight = false
    
    // Gamepad input (analog movement converted to digital)
    const gamepadForward = this.gamepadInput.movement.y > 0.1
    const gamepadBackward = this.gamepadInput.movement.y < -0.1
    const gamepadLeft = this.gamepadInput.movement.x < -0.1
    const gamepadRight = this.gamepadInput.movement.x > 0.1
    
    // Combine keyboard, touch, and gamepad input (OR logic - any input works)
    this.input.forward = keyForward || touchForward || gamepadForward
    this.input.backward = keyBackward || touchBackward || gamepadBackward
    this.input.left = keyLeft || touchLeft || gamepadLeft
    this.input.right = keyRight || touchRight || gamepadRight
    const touchWalk = this.touchState.runTouch !== null && this.touchState.activeTouches.has(this.touchState.runTouch)
    this.input.jump = false // jump is triggered automatically at ledges only
    this.input.confirm = keyConfirm || this.gamepadInput.jump || this.virtualJumpPressed
    this.input.attack = keyAttack || this.gamepadInput.action || this.virtualAttackPressed
    this.input.run = !(keyWalk || this.gamepadInput.run || touchWalk)
    
    // Store analog values for smooth movement (gamepad only; already radially deadzoned).
    if (this.gamepadInput.movement.lengthSq() > 1e-6) {
      this.input.analogMovement = this.gamepadInput.movement.clone()
    } else {
      this.input.analogMovement = new THREE.Vector2()
    }
    
    // Touch camera input (single-finger drag for looking)
    if (this.touchState.activeLookTouch !== null) {
      // Convert touch delta to camera rotation
      // Use higher sensitivity for touch since deltas are pixel-based
      const lookSensitivity = 0.0085
      // Use the look delta even if small - let the camera manager handle deadzone
      this.input.analogCamera = this.touchState.lastLookDelta.clone().multiplyScalar(lookSensitivity)
    } else {
      // No touch look, use gamepad or clear
      this.input.analogCamera = this.gamepadInput.camera.clone()
    }
    
    // Reset touch deltas after processing (they'll be updated on next touch move)
    // Note: We don't reset here to allow continuous movement during touch
  }

  // ============================================================================
  // TOUCH INPUT HANDLING
  // ============================================================================
  
  private handleTouchStart(event: TouchEvent): void {
    if (!this.shouldHandleGameplayTouchEvent(event)) return
    event.preventDefault()
    
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i]
      const touchInfo = {
        x: touch.clientX,
        y: touch.clientY,
        startX: touch.clientX,
        startY: touch.clientY,
        prevX: touch.clientX,
        prevY: touch.clientY
      }
      
      this.touchState.activeTouches.set(touch.identifier, touchInfo)

      const zone: 'navigate' | 'look' = touch.clientX < (window.innerWidth * 0.5) ? 'navigate' : 'look'
      this.touchZoneById.set(touch.identifier, zone)

      if (zone === 'look' && this.touchState.activeLookTouch === null) {
        this.touchState.activeLookTouch = touch.identifier
        this.touchState.lastLookDelta.set(0, 0)
        this.touchCameraVelocity.set(0, 0) // cancel any inertia from previous swipe
        this.cameraManager.setTouchLookActive(true)
      }

      // Old-feel gesture: double-tap + hold on the navigate curtain to run.
      if (zone === 'navigate') {
        const now = performance.now()
        const dt = now - this.touchState.lastTapTime
        const dx = touch.clientX - this.touchState.lastTapX
        const dy = touch.clientY - this.touchState.lastTapY
        const distSq = dx * dx + dy * dy
        const isDoubleTap = dt < 320 && distSq < (64 * 64)
        if (isDoubleTap) {
          this.touchState.runTouch = touch.identifier
        }
        this.touchState.lastTapTime = now
        this.touchState.lastTapX = touch.clientX
        this.touchState.lastTapY = touch.clientY
      }

      // Tap-to-move should work from either side; drag can still control camera.
      this.touchTapCandidates.set(touch.identifier, {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        moved: false,
      })
    }

    this.updateInputState()
  }
  
  /**
   * Reassign touch roles: one finger drag = camera look, tap = navigation.
   */
  private reassignTouchRoles(): void {
    if (this.touchState.activeTouches.size === 0) {
      this.touchState.activeLookTouch = null
      this.touchState.runTouch = null
      this.touchState.movementDirection.set(0, 0)
      this.touchState.lastLookDelta.set(0, 0)
      return
    }

    if (
      this.touchState.activeLookTouch !== null &&
      this.touchState.activeTouches.has(this.touchState.activeLookTouch) &&
      this.touchZoneById.get(this.touchState.activeLookTouch) === 'look'
    ) {
      return
    }

    const replacementTouchId = Array.from(this.touchState.activeTouches.keys())
      .find(id => this.touchZoneById.get(id) === 'look') ?? null

    this.touchState.activeLookTouch = replacementTouchId
    this.touchState.lastLookDelta.set(0, 0)
    this.cameraManager.setTouchLookActive(replacementTouchId !== null)
  }
  
  private handleTouchMove(event: TouchEvent): void {
    if (!this.shouldHandleGameplayTouchEvent(event)) return
    event.preventDefault()
    
    // Update touch positions and calculate deltas
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i]
      const touchId = touch.identifier
      const touchInfo = this.touchState.activeTouches.get(touchId)
      
      if (!touchInfo) continue
      
      const deltaX = touch.clientX - touchInfo.x
      const deltaY = touch.clientY - touchInfo.y
      
      const tapCandidate = this.touchTapCandidates.get(touchId)
      if (tapCandidate) {
        const movedDist = Math.hypot(
          touch.clientX - tapCandidate.startX,
          touch.clientY - tapCandidate.startY,
        )
        // Slightly larger threshold improves reliability on small/mobile screens.
        if (movedDist > 16) tapCandidate.moved = true
      }
      
      // Update previous position for next frame
      touchInfo.prevX = touchInfo.x
      touchInfo.prevY = touchInfo.y
      
      // Update current position
      touchInfo.x = touch.clientX
      touchInfo.y = touch.clientY

      if (touchId === this.touchState.activeLookTouch) {
        // Accumulate deltas so sub-frame touchmove events aren't lost
        this.touchState.lastLookDelta.x += deltaX
        this.touchState.lastLookDelta.y += deltaY
      }
    }

    if (this.touchState.activeLookTouch === null) {
      this.touchState.lastLookDelta.set(0, 0)
    }

    // Update input state to process touch movement
    this.updateInputState()
  }
  
  private handleTouchEnd(event: TouchEvent): void {
    if (!this.shouldHandleGameplayTouchEvent(event)) return
    event.preventDefault()
    
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i]
      const touchId = touch.identifier

      // Tap-to-navigate: quick touch with minimal movement (from either side).
      const tapCandidate = this.touchTapCandidates.get(touchId)
      if (tapCandidate) {
        const tapDuration = performance.now() - tapCandidate.startTime
        if (!tapCandidate.moved && tapDuration < 360) {
          this.setNavigationTargetFromScreenTap(touch.clientX, touch.clientY)
        }
      }

      if (this.touchState.runTouch === touchId) {
        this.touchState.runTouch = null
      }

      if (this.touchState.activeLookTouch === touchId) {
        // Capture any un-consumed delta as the initial momentum for inertia
        const ld = this.touchState.lastLookDelta
        if (ld.lengthSq() > 0.25) {
          this.touchCameraVelocity.copy(ld)
        }
        this.touchState.activeLookTouch = null
        this.touchState.lastLookDelta.set(0, 0)
        this.cameraManager.setTouchLookActive(false)
      }
      
      this.touchState.activeTouches.delete(touchId)
      this.touchZoneById.delete(touchId)
      this.touchTapCandidates.delete(touchId)
    }
    
    // Reassign touch roles based on remaining touches
    this.reassignTouchRoles()
    
    // Clear all deltas when no touches remain
    if (this.touchState.activeTouches.size === 0) {
      this.touchState.lastLookDelta.set(0, 0)
      this.touchState.movementDirection.set(0, 0)
      this.updateInputState()
    }
  }

  private setNavigationTargetFromScreenTap(screenX: number, screenY: number): void {
    const camera = this.cameraManager.getCamera()
    const ndc = new THREE.Vector2(
      (screenX / window.innerWidth) * 2 - 1,
      -(screenY / window.innerHeight) * 2 + 1,
    )

    this.touchRaycaster.setFromCamera(ndc, camera)

    // ── Priority 1: NPCs (screen-space proximity) ─────────────────────────
    // NPC models are SkinnedMesh — standard raycasting hits bind-pose geometry
    // (T-pose), not the visible animated pose. Use screen-space projection instead.
    if (this.npcSystem) {
      const TAP_RADIUS_PX = 60 // screen-pixel threshold for a "hit"
      const scratchVec = new THREE.Vector3()
      let closestNpcId: string | null = null
      let closestDistSq = TAP_RADIUS_PX * TAP_RADIUS_PX

      for (const npc of this.npcSystem.getAllNPCs()) {
        // Project NPC center (feet + half character height) to screen
        scratchVec.copy(npc.position)
        scratchVec.y += 0.9 // roughly chest height
        scratchVec.project(camera)

        // NDC → screen pixels
        const sx = (scratchVec.x * 0.5 + 0.5) * window.innerWidth
        const sy = (-scratchVec.y * 0.5 + 0.5) * window.innerHeight

        // Skip NPCs behind the camera
        if (scratchVec.z > 1) continue

        const dx = sx - screenX
        const dy = sy - screenY
        const d2 = dx * dx + dy * dy
        if (d2 < closestDistSq) {
          closestDistSq = d2
          closestNpcId = npc.id
        }
      }

      if (closestNpcId) {
        const npc = this.npcSystem.getNPC(closestNpcId)!
        this.navigationTargetEntity = { type: 'npc', id: closestNpcId }
        this.navigationTarget = npc.position.clone()
        this.showNavigationMarker(this.navigationTarget, 0xffcc00) // gold for NPCs
        traceInputCommand({ source: 'touch', target: 'player', command: 'navigate-tap-npc', result: 'executed', details: { npcId: closestNpcId } })
        return
      }
    }

    // ── Priority 2: special scene objects ────────────────────────────────
    if (this.objectManager) {
      const SKIP_TYPES = new Set(['land', 'ocean'])
      const objMeshes: THREE.Object3D[] = []
      const meshToObjId = new Map<string, string>() // mesh uuid → object id
      for (const obj of this.objectManager.getAllObjects()) {
        if (SKIP_TYPES.has(obj.type)) continue
        obj.mesh.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            objMeshes.push(child)
            meshToObjId.set(child.uuid, obj.id)
          }
        })
        // Also include the root if it IS a Mesh
        if (obj.mesh instanceof THREE.Mesh && !meshToObjId.has(obj.mesh.uuid)) {
          objMeshes.push(obj.mesh)
          meshToObjId.set(obj.mesh.uuid, obj.id)
        }
      }
      if (objMeshes.length > 0) {
        const objHits = this.touchRaycaster.intersectObjects(objMeshes, false)
        if (objHits.length > 0) {
          const objId = meshToObjId.get(objHits[0].object.uuid)
          if (objId) {
            const managed = this.objectManager.getObject(objId)!
            const pos = managed.mesh.getWorldPosition(new THREE.Vector3())
            pos.y = this.collisionSystem.getGroundHeight(pos.x, pos.z)
            this.navigationTargetEntity = { type: 'object', id: objId }
            this.navigationTarget = pos
            this.showNavigationMarker(pos, 0xcc44ff) // purple for special objects
            traceInputCommand({ source: 'touch', target: 'player', command: 'navigate-tap-object', result: 'executed', details: { objId } })
            return
          }
        }
      }
    }

    // ── Priority 3: land surface ──────────────────────────────────────────
    const landMeshes: THREE.Object3D[] = []
    this.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      const ud = obj.userData ?? {}
      if (ud.type === 'land' || ud.landType === 'plane' || ud.landType === 'box' || ud.landType === 'sphere' || ud.landType === 'cylinder') {
        landMeshes.push(obj)
      }
    })

    if (landMeshes.length > 0) {
      const hits = this.touchRaycaster.intersectObjects(landMeshes, true)
      if (hits.length > 0) {
        this.navigationTargetEntity = null
        this.navigationTarget = hits[0].point.clone()
        this.showNavigationMarker(this.navigationTarget, 0x2ea8ff) // blue for terrain
        traceInputCommand({
          source: 'touch',
          target: 'player',
          command: 'navigate-tap',
          result: 'executed',
          details: {
            x: Number(screenX.toFixed(1)),
            y: Number(screenY.toFixed(1)),
            world: this.navigationTarget.toArray().map(value => Number(value.toFixed(2)))
          }
        })
        return
      }
    }

    // ── Fallback: horizontal plane at local ground height ─────────────────
    const baseGround = this.collisionSystem.getGroundHeight(this.state.position.x, this.state.position.z)
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -baseGround)
    const hit = new THREE.Vector3()
    if (this.touchRaycaster.ray.intersectPlane(plane, hit)) {
      hit.y = this.collisionSystem.getGroundHeight(hit.x, hit.z)
      this.navigationTargetEntity = null
      this.navigationTarget = hit
      this.showNavigationMarker(this.navigationTarget, 0x2ea8ff)
      traceInputCommand({
        source: 'touch',
        target: 'player',
        command: 'navigate-tap',
        result: 'executed',
        details: {
          x: Number(screenX.toFixed(1)),
          y: Number(screenY.toFixed(1)),
          world: this.navigationTarget.toArray().map(value => Number(value.toFixed(2)))
        }
      })
    }
  }

  private showNavigationMarker(position: THREE.Vector3, color: number = 0x2ea8ff): void {
    if (!this.navigationMarker) {
      const ring = new THREE.RingGeometry(0.24, 0.34, 40)
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.92,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
      this.navigationMarker = new THREE.Mesh(ring, mat)
      this.navigationMarker.rotation.x = -Math.PI / 2
      this.navigationMarker.renderOrder = 999
      this.navigationMarker.visible = false
      this.scene.add(this.navigationMarker)
    }

    // Update ring colour when entity type changes.
    ;(this.navigationMarker.material as THREE.MeshBasicMaterial).color.setHex(color)

    this.navigationMarker.position.set(position.x, position.y + 0.03, position.z)
    this.navigationMarker.visible = true
    this.navigationMarker.scale.setScalar(1)
  }

  private updateNavigationMarker(): void {
    if (!this.navigationMarker || !this.navigationMarker.visible) return

    // For NPC targets: keep the ring glued to the NPC's current feet position.
    if (this.navigationTargetEntity?.type === 'npc' && this.navigationTarget) {
      this.navigationMarker.position.set(
        this.navigationTarget.x,
        this.navigationTarget.y + 0.03,
        this.navigationTarget.z,
      )
    }

    const t = performance.now() * 0.004
    const pulse = 1 + Math.sin(t) * 0.08
    this.navigationMarker.scale.setScalar(pulse)

    const mat = this.navigationMarker.material as THREE.MeshBasicMaterial
    mat.opacity = this.navigationTarget ? 0.92 : 0.0
    if (!this.navigationTarget) {
      this.navigationMarker.visible = false
    }
  }
  
  private handleTouchCancel(event: TouchEvent): void {
    // Same as touch end
    this.handleTouchEnd(event)
  }

  private shouldHandleGameplayTouchEvent(event: TouchEvent): boolean {
    const target = event.target
    if (!(target instanceof Element)) return true

    return !target.closest(
      '#dialogue-overlay, #battle-overlay, #debug-editor, #mobile-start-btn, #mobile-jump-btn, #mobile-ranged-btn, button'
    )
  }

  // ============================================================================
  // GAMEPAD INPUT HANDLING
  // ============================================================================
  
  public handleGamepadInput(input: GamepadPlayerInput): void {
    this.gamepadInput = {
      movement: input.movement.clone(),
      camera: input.camera.clone(),
      jump: input.jump,
      run: input.run,
      action: input.action,
      menu: input.menu
    }
    
    // CRITICAL FIX: Update input state immediately when gamepad input changes
    // This ensures gamepad input is processed even without keyboard events
    this.updateInputState()
  }

  // ============================================================================
  // MOVEMENT SYSTEM
  // ============================================================================

  /**
   * Lightweight camera-only update called by the main loop while the game is
   * paused (e.g. inventory open).  Applies accumulated touch look deltas and
   * inertia to the camera without running physics, movement, or collision.
   */
  public updateTouchCamera(): void {
    if (this.touchState.activeLookTouch !== null) {
      const rawX = this.touchState.lastLookDelta.x
      const rawY = this.touchState.lastLookDelta.y
      if (Math.abs(rawX) > 0.5 || Math.abs(rawY) > 0.5) {
        this.cameraManager.updatePlayerCameraFromTouch(rawX, rawY)
        this.touchCameraVelocity.set(rawX, rawY)
      }
      this.touchState.lastLookDelta.set(0, 0)
    } else if (this.touchCameraVelocity.lengthSq() > 0.25) {
      this.cameraManager.updatePlayerCameraFromTouch(
        this.touchCameraVelocity.x,
        this.touchCameraVelocity.y,
      )
      this.touchCameraVelocity.multiplyScalar(0.82)
      if (this.touchCameraVelocity.lengthSq() < 0.25) {
        this.touchCameraVelocity.set(0, 0)
      }
    }
  }

  public update(deltaTime: number): void {
    // Always update movement and input
    this.updateMovement(deltaTime)
    
    // Update collision system
    this.collisionSystem.updatePlayerPosition(this.state.position)
    
    // Don't update until player is initialized
    if (!this.mesh) return
    
    // Footstep SFX — triggered at an interval that matches walk/run/sprint animation speed
    // Each footstep also counts toward the moon cycle (stepListener).
    if (this.state.isMoving && this.state.onGround && !this.state.isSwimming && !this.state.isPushing) {
      this.footstepTimer -= deltaTime
      if (this.footstepTimer <= 0) {
        const kind = this.state.isSprinting ? 'sprint' : this.state.isRunning ? 'run' : 'walk'
        this.soundSystem?.playFootstep(kind)
        this.stepListener?.()
        // Reset timer: walk ≅20 steps/10 s, run ≅35 steps/10 s, sprint ≅50 steps/10 s
        this.footstepTimer = kind === 'sprint' ? 0.20 : kind === 'run' ? 0.28 : 0.48
      }
    } else {
      this.footstepTimer = 0 // reset so next step fires immediately when moving again
    }
    this.updatePhysics(deltaTime)
    this.updateVisuals()
    this.updateCamera(deltaTime)
    
    // Log state occasionally (commented out to reduce spam)
    // if (Math.random() < 0.01) {
    //   logger.debug(LogModule.PLAYER, `State: pos=(${this.state.position.x.toFixed(2)}, ${this.state.position.y.toFixed(2)}, ${this.state.position.z.toFixed(2)}), vel=(${this.state.velocity.x.toFixed(2)}, ${this.state.velocity.y.toFixed(2)}, ${this.state.velocity.z.toFixed(2)}), onGround=${this.state.onGround}, moving=${this.state.isMoving}`)
    // }
  }

  private updateMovement(deltaTime: number): void {
    // ---- Contextual confirm button (battle / dialogue) ----
    const confirmPressed = this.input.jump || this.input.confirm
    // A modal UI (quick menu / system Menu) owns confirm while it is open.
    if (confirmPressed && this.contextInputBlocker?.()) this.actionConsumedThisPress = true
    if (confirmPressed && !this.actionConsumedThisPress) {
      const source = this.getConfirmInputSource()
      let consumed = false
      if (this.battleManager) {
        consumed = this.battleManager.handleConfirmActionButton(source)
      }
      if (!consumed && this.dialogueManager) {
        consumed = this.dialogueManager.handleActionButton(source)
      }
      if (!consumed && this.pickupManager) {
        consumed = this.pickupManager.handleActionButton(source)
      }
      // Jump spots come last: talking, the Keeper and pickups win where they overlap
      if (!consumed && this.jumpManager) {
        consumed = this.jumpManager.handleActionButton(source)
      }
      traceInputCommand({
        source,
        target: 'player',
        command: 'confirm/context',
        result: consumed ? 'consumed' : 'ignored',
        details: {
          battleActive: this.battleManager?.isBattleActive() ?? false,
          dialogueActive: this.dialogueManager?.isDialogueActive() ?? false
        }
      })
      if (consumed) {
        this.actionConsumedThisPress = true
      }
    }
    if (!confirmPressed) {
      this.actionConsumedThisPress = false
    }

    // ---- Attack button (battle initiation) ----
    const attackPressed = this.input.attack
    if (attackPressed && this.contextInputBlocker?.()) this.attackConsumedThisPress = true
    if (attackPressed && !this.attackConsumedThisPress) {
      const source = this.getAttackInputSource()
      if (this.battleManager) {
        const consumed = this.battleManager.handleAttackButton(source)
        traceInputCommand({
          source,
          target: 'player',
          command: 'attack/context',
          result: consumed ? 'consumed' : 'ignored',
          details: { battleActive: this.battleManager.isBattleActive() }
        })
        if (consumed) {
          this.attackConsumedThisPress = true
        }
      }
    }
    if (!attackPressed) {
      this.attackConsumedThisPress = false
    }

    // Block movement while dialogue or battle is active, or while casting in the field
    if (this.castLock ||
        (this.dialogueManager && this.dialogueManager.isDialogueActive()) ||
        (this.battleManager && this.battleManager.isBattleActive())) {
      this.navigationTarget = null
      this.navigationTargetEntity = null
      if (this.navigationMarker) {
        this.navigationMarker.visible = false
      }
      this.state.velocity.x *= 0.85
      this.state.velocity.z *= 0.85
      this.state.isMoving = false
      this.state.isRunning = false
      return
    }

    // Create movement direction
    const moveDirection = new THREE.Vector3()
    
    // Check if we have analog gamepad input
    const hasAnalogInput = !!this.input.analogMovement && this.input.analogMovement.lengthSq() > 1e-6
    const hasDigitalInput = this.input.forward || this.input.backward || this.input.left || this.input.right
    const hasManualMovementInput = hasAnalogInput || hasDigitalInput

    // Movement is relative to the view (the camera, or the indoor rig's settled direction)
    const cameraDirection = this.cameraManager.getMoveForward(
      new THREE.Vector3(),
      hasAnalogInput ? this.input.analogMovement!.x : Number(!!this.input.right) - Number(!!this.input.left),
      hasAnalogInput ? this.input.analogMovement!.y : Number(!!this.input.forward) - Number(!!this.input.backward),
    )

    // Manual input cancels tap-to-navigate.
    if (hasManualMovementInput) {
      this.navigationTarget = null
      this.navigationTargetEntity = null
    }

    // Refresh NPC navigation target each frame so it tracks the NPC as it wanders.
    if (this.navigationTargetEntity?.type === 'npc' && this.npcSystem) {
      const trackedNPC = this.npcSystem.getNPC(this.navigationTargetEntity.id)
      if (trackedNPC) {
        this.navigationTarget = trackedNPC.position.clone()
      } else {
        // NPC no longer exists (defeated?)
        this.navigationTarget = null
        this.navigationTargetEntity = null
      }
    }
    
    let navigationDistance = Number.POSITIVE_INFINITY

    if (hasAnalogInput) {
      // Use analog gamepad input for smooth movement
      const analogX = this.input.analogMovement!.x
      const analogY = this.input.analogMovement!.y
      
      // Full 360° direction from the stick — no per-axis gates (the radial
      // deadzone in InputSystem already removes noise), so diagonals are smooth.
      const forwardDir = cameraDirection.clone().setY(0).normalize()
      const rightDir = forwardDir.clone().cross(new THREE.Vector3(0, 1, 0)).normalize()
      moveDirection.addScaledVector(forwardDir, analogY).addScaledVector(rightDir, analogX)
    } else {
      // Use digital keyboard/button input
      if (this.input.forward) {
        moveDirection.add(cameraDirection.clone().setY(0).normalize())
      }
      if (this.input.backward) {
        moveDirection.sub(cameraDirection.clone().setY(0).normalize())
      }
      if (this.input.left) {
        moveDirection.sub(cameraDirection.clone().setY(0).cross(new THREE.Vector3(0, 1, 0)).normalize())
      }
      if (this.input.right) {
        moveDirection.add(cameraDirection.clone().setY(0).cross(new THREE.Vector3(0, 1, 0)).normalize())
      }

      // Tap-to-navigate movement when there is no manual directional input.
      if (!hasDigitalInput && this.navigationTarget) {
        const toTarget = this.navigationTarget.clone().sub(this.state.position)
        toTarget.y = 0
        const dist = toTarget.length()
        navigationDistance = dist

        // Arrival distance: stand in front of NPCs / objects, touch point for terrain.
        const arrivalDist =
          this.navigationTargetEntity?.type === 'npc' ? 2.0
          : this.navigationTargetEntity?.type === 'object' ? 1.5
          : 0.30

        if (dist < arrivalDist) {
          this.navigationTarget = null
          this.navigationTargetEntity = null
          if (this.navigationMarker) this.navigationMarker.visible = false
        } else {
          toTarget.normalize()
          moveDirection.add(toTarget)
        }
      }
    }
    
    // Apply movement
    if (moveDirection.length() > 0) {
      // For analog input, preserve the magnitude for variable speed
      // Stick tilt past GAMEPAD_MOVE.fullSpeedAt moves exactly as fast as the D-pad;
      // a light touch still creeps for careful positioning.
      const inputMagnitude = hasAnalogInput ? moveSpeedScale(Math.min(this.input.analogMovement!.length(), 1.0)) : 1.0
      
      // Normalize direction but preserve analog magnitude
      moveDirection.normalize()
      
      // Determine speed
      const navigating = !hasManualMovementInput && this.navigationTarget !== null
      let baseSpeed = this.input.run ? this.config.runSpeed : this.config.walkSpeed
      if (navigating) {
        // Old-feel behavior: move fast toward the marker, then ease down to walk.
        const slowDownStartDistance = 3.0
        if (navigationDistance >= slowDownStartDistance) {
          baseSpeed = this.config.runSpeed
        } else {
          const t = Math.max(0, navigationDistance / slowDownStartDistance)
          baseSpeed = this.config.walkSpeed + (this.config.runSpeed - this.config.walkSpeed) * t
        }
      }
      // Upgrade to sprint speed once sprintTimer has matured
      if (this.state.isSprinting) baseSpeed = this.config.sprintSpeed
      if (this.state.isSwimming) baseSpeed = this.input.run ? this.config.swimFastSpeed : this.config.swimSpeed
      const speed = baseSpeed * inputMagnitude * this.abilityMods.speedScale // Scale by analog input magnitude
      const movement = moveDirection.multiplyScalar(speed) // Don't multiply by deltaTime yet
      
      // Apply horizontal movement (velocity in units/second)
      this.state.velocity.x = movement.x
      this.state.velocity.z = movement.z
      this.state.isMoving = true
      this.state.isRunning = navigating ? navigationDistance > 1.1 : this.input.run
      // Advance sprint timer when running; transition after SPRINT_THRESHOLD seconds
      if (this.state.isRunning && !this.state.isSwimming) {
        this.sprintTimer += deltaTime
        this.state.isSprinting = this.sprintTimer >= this.SPRINT_THRESHOLD
      } else {
        this.sprintTimer = 0
        this.state.isSprinting = false
      }
      
      // (Speed debug logging removed to avoid per-frame console.log overhead)
      
      // logger.debug(LogModule.PLAYER, `Movement: speed=${speed}, direction=(${moveDirection.x.toFixed(2)}, ${moveDirection.z.toFixed(2)}), input=(${this.input.forward},${this.input.backward},${this.input.left},${this.input.right})`)
    } else {
      // Apply friction when not moving
      this.state.velocity.x *= this.config.friction
      this.state.velocity.z *= this.config.friction
      this.state.isMoving = false
      this.state.isRunning = false
      
      // Log when no movement input (commented out to reduce spam)
      // if (this.input.forward || this.input.backward || this.input.left || this.input.right) {
      //   logger.debug(LogModule.PLAYER, `No movement despite input: forward=${this.input.forward}, backward=${this.input.backward}, left=${this.input.left}, right=${this.input.right}`)
      // }
    }
    
    // Jump-spot flight: the horizontal speed of a launchTo() arc is held until
    // landing, so stick input cannot cut the jump short (there is no auto-jump:
    // jumping happens only at marked jump spots, see JumpSpotSystem).
    if (this.jumpFlight) {
      if (this.state.isSwimming || (this.state.onGround && this.sinceLaunch > 0.15)) {
        this.jumpFlight = null
      } else {
        this.state.velocity.x = this.jumpFlight.vx
        this.state.velocity.z = this.jumpFlight.vz
        this.state.isMoving = true
      }
    }

    this.updateAutoClimb(deltaTime)

    // Reset jump flag when on ground
    if (this.state.onGround) {
      this.state.canJump = true
    }
  }

  /**
   * Jump-spot launch: a ballistic arc from the current position that lands the
   * feet on `landing` (world position of the landing ground). The arc peaks
   * `apex` metres above the higher of take-off and landing. Returns false when
   * the player cannot jump now (airborne, swimming).
   */
  public launchTo(landing: THREE.Vector3, apex = 1.2): boolean {
    if (!this.state.onGround || this.state.isSwimming) return false
    const g = this.config.gravity * this.abilityMods.gravityScale
    if (g <= 0) return false
    const pos = this.state.position
    const feet = pos.y - this.config.height * 0.5
    const peak = Math.max(feet, landing.y) + Math.max(0.3, apex)
    const vy = Math.sqrt(2 * g * (peak - feet))
    const tUp = vy / g
    const tDown = Math.sqrt(2 * (peak - landing.y) / g)
    const t = tUp + tDown
    const vx = (landing.x - pos.x) / t
    const vz = (landing.z - pos.z) / t
    this.navigationTarget = null
    this.navigationTargetEntity = null
    this.jumpFlight = { vx, vz }
    this.state.velocity.set(vx, vy, vz)
    this.state.canJump = false
    this.state.onGround = false
    this.markLaunched()
    return true
  }

  /** True while a jump-spot arc is in the air. */
  public isJumpFlightActive(): boolean {
    return this.jumpFlight !== null
  }

  private markLaunched(): void {
    this.sinceLaunch = 0
  }

  /** Max distance the capsule may be pulled down onto the ground while walking. */
  private snapDistance(deltaTime: number): number {
    const hSpeed = Math.hypot(this.state.velocity.x, this.state.velocity.z)
    // tan(60°) ≈ 1.73: steepest walkable surface (CollisionWorld minNormalY 0.5)
    return this.config.maxStepHeight + this.snapDistanceExtra + hSpeed * deltaTime * 1.73
  }

  /** Critically damped decay of the visual step offset toward 0. */
  private updateStepSmoothing(deltaTime: number): void {
    const maxOff = Math.max(0.2, this.config.maxStepHeight + 0.3)
    this.stepSmoothOffset = THREE.MathUtils.clamp(this.stepSmoothOffset, -maxOff, maxOff)
    const omega = 2 / Math.max(0.01, this.stepSmoothTime)
    const x = this.stepSmoothOffset
    const v = this.stepSmoothVel
    const e = Math.exp(-omega * deltaTime)
    const t = (v + omega * x) * deltaTime
    this.stepSmoothVel = (v - omega * t) * e
    this.stepSmoothOffset = (x + t) * e
    if (Math.abs(this.stepSmoothOffset) < 1e-4 && Math.abs(this.stepSmoothVel) < 1e-3) {
      this.stepSmoothOffset = 0
      this.stepSmoothVel = 0
    }
  }

  /** Ledge climb needs no button: hold toward a climbable ledge briefly. */
  private updateAutoClimb(deltaTime: number): void {
    const holdingMove = this.input.forward || this.input.backward || this.input.left || this.input.right
    if (!this.climbSystem || !holdingMove || !this.state.onGround || this.state.isSwimming || !this.isClimbableAhead()) {
      this.climbHoldTimer = 0
      this.climbConsumedThisPress = false
      return
    }
    if (this.climbConsumedThisPress) return
    this.climbHoldTimer += deltaTime
    if (this.climbHoldTimer >= this.AUTO_CLIMB_HOLD_TIME) {
      this.climbHoldTimer = 0
      this.tryClimb()
    }
  }

  private isClimbableAhead(): boolean {
    if (!this.climbSystem) return false
    const yaw = this.mesh?.rotation.y ?? 0
    const facingDir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
    const feetY = this.state.position.y - this.config.height * 0.5
    const playerFeet = new THREE.Vector3(this.state.position.x, feetY, this.state.position.z)
    return !!this.climbSystem.checkClimbable(playerFeet, facingDir, this.config.radius, this.config.height, this.config.maxStepHeight)
  }

  /** While this returns true, confirm/fight are not routed to battle/dialogue/pickup. */
  public setContextInputBlocker(fn: (() => boolean) | null): void {
    this.contextInputBlocker = fn
  }

  /**
   * Call every frame while a world-freezing menu is open (update() isn't running):
   * a confirm/fight key still held when the menu closes must not fire in the world.
   */
  public suppressHeldActions(): void {
    if (this.input.jump || this.input.confirm) this.actionConsumedThisPress = true
    if (this.input.attack) this.attackConsumedThisPress = true
  }

  private updatePhysics(deltaTime: number): void {
    this.updateWaterState()
    if (this.state.isSwimming) {
      this.updateSwimPhysics(deltaTime)
    } else if (this.collisionSystem.hasWorld()) {
      this.updatePhysicsWorld(deltaTime)
    } else {
      this.updatePhysicsHeightmap(deltaTime)
    }
    this.airTime = this.state.onGround ? 0 : this.airTime + deltaTime
    this.groundedTime = this.state.onGround ? this.groundedTime + deltaTime : 0
    this.sinceLaunch += deltaTime
    this.updateStepSmoothing(deltaTime)
  }

  private updatePhysicsHeightmap(deltaTime: number): void {
    const wasGrounded = this.state.onGround

    // Stop at walls / steep faces before integrating (also drives the push anim)
    this.applyWallBlocking(deltaTime)

    // Apply gravity
    if (!this.state.onGround) { // Only apply gravity if not on ground
      this.state.velocity.y -= this.config.gravity * this.abilityMods.gravityScale * deltaTime
      // Hover caps descent speed
      if (this.state.velocity.y < -this.abilityMods.maxFallSpeed) this.state.velocity.y = -this.abilityMods.maxFallSpeed
    }
    
    // Apply air resistance
    if (!this.state.onGround) {
      this.state.velocity.x *= this.config.airResistance
      this.state.velocity.z *= this.config.airResistance
    }
    
    // Calculate new position (reuse temp vector to avoid per-frame allocation)
    this._tempNewPosition.copy(this.state.position).addScaledVector(this.state.velocity, deltaTime)
    
    // Check collision
    let collision = this.collisionSystem.checkCollision('player', this._tempNewPosition)

    // The capsule's side samples treat steep heightmap "ramps" (walls, trees,
    // buildings baked into the level heightmap) as ground and pop the player
    // on top. Detect that lift and treat it as a wall: slide, else stay put.
    if (collision.hasCollision && this.isSideStepUp(collision.correctedPosition, this._tempNewPosition)) {
      const dx = this._tempNewPosition.x - this.state.position.x
      const dz = this._tempNewPosition.z - this.state.position.z
      const len = Math.hypot(dx, dz)
      const dirX = len > 1e-5 ? dx / len : 0
      const dirZ = len > 1e-5 ? dz / len : 0
      const n = this.estimateWallNormal(this._tempNewPosition.x, this._tempNewPosition.z, dirX, dirZ)
      // Zero-length move = already blocked by applyWallBlocking this frame; it owns the push timer.
      if (len > 1e-5) this.registerWallContact(n.x, n.z, deltaTime, dirX, dirZ)

      const into = this.state.velocity.x * n.x + this.state.velocity.z * n.z
      if (into < 0) {
        this.state.velocity.x -= into * n.x
        this.state.velocity.z -= into * n.z
      }
      // Retry with the slide velocity; if that also climbs, don't move horizontally.
      this._tempNewPosition.copy(this.state.position).addScaledVector(this.state.velocity, deltaTime)
      collision = this.collisionSystem.checkCollision('player', this._tempNewPosition)
      if (collision.hasCollision && this.isSideStepUp(collision.correctedPosition, this._tempNewPosition)) {
        this.state.velocity.x = 0
        this.state.velocity.z = 0
        this._tempNewPosition.set(this.state.position.x, this._tempNewPosition.y, this.state.position.z)
        collision = this.collisionSystem.checkCollision('player', this._tempNewPosition)
        if (collision.hasCollision && this.isSideStepUp(collision.correctedPosition, this._tempNewPosition)) {
          // Already wedged against the face: hold height instead of popping up.
          collision.correctedPosition.y = Math.max(
            this._tempNewPosition.y,
            this.collisionSystem.getGroundHeight(this._tempNewPosition.x, this._tempNewPosition.z) + this.config.height * 0.5
          )
        }
      }
    }
    
    // Debug: Log collision results occasionally (disabled)
    // if (Math.random() < 0.01 && collision.hasCollision) { // 1% chance and only when collision happens
    //   console.log(`🔍 Collision Result: hasCollision=${collision.hasCollision}, penetration=${collision.penetrationDepth.toFixed(3)}, normal=(${collision.normal.x.toFixed(2)}, ${collision.normal.y.toFixed(2)}, ${collision.normal.z.toFixed(2)})`)
    // }
    
    if (collision.hasCollision) {
      // Handle collision
      this.state.position.copy(collision.correctedPosition)

      // Horizontal push-out from AABB walls counts as pushing against a flat wall
      if (Math.abs(collision.normal.y) < 0.3) {
        this.registerWallContact(collision.normal.x, collision.normal.z, deltaTime)
      }

      // Ground contact from collision normal (lenient threshold for uneven terrain)
      const isGroundCollision = collision.normal.y > 0.2
      if (isGroundCollision) {
        this.state.onGround = true
        if (this.state.velocity.y < 0) this.state.velocity.y = 0
      } else {
        // If this was likely a wall collision, keep grounded if we're still near terrain.
        const groundHeight = this.collisionSystem.getGroundHeight(this.state.position.x, this.state.position.z)
        const capsuleBottomY = this.state.position.y - (this.config.height * 0.5)
        this.state.onGround = capsuleBottomY <= (groundHeight + this.config.groundCheckDistance)
      }
      
      // Debug: Log collision handling (disabled)
      // if (Math.random() < 0.02) { // 2% chance per frame (was 5%)
      //   console.log(`💥 Collision: corrected to (${this.state.position.x.toFixed(2)}, ${this.state.position.y.toFixed(2)}, ${this.state.position.z.toFixed(2)}), onGround=${this.state.onGround}, normal=(${collision.normal.x.toFixed(2)}, ${this.state.velocity.y.toFixed(2)}, ${this.state.velocity.z.toFixed(2)})`)
      // }
    } else {
      // No collision, update position
      this.state.position.copy(this._tempNewPosition)

      // Probe terrain directly and derive grounded state.
      const groundHeight = this.collisionSystem.getGroundHeight(this.state.position.x, this.state.position.z)
      const capsuleBottomY = this.state.position.y - (this.config.height * 0.5)
      const distanceToGround = capsuleBottomY - groundHeight
      const isNotMovingUp = this.state.velocity.y <= 0.5
      // Walking downhill / down steps: stay glued to the ground (snap down)
      // instead of briefly going airborne every frame.
      const reach = wasGrounded ? this.snapDistance(deltaTime) : this.config.groundCheckDistance
      const groundedByProbe = distanceToGround <= reach && isNotMovingUp

      this.state.onGround = groundedByProbe
      if (groundedByProbe) {
        // Snap capsule bottom to terrain and clear negative vertical velocity.
        const drop = distanceToGround
        if (drop > this.config.groundCheckDistance) this.stepSmoothOffset += drop
        this.state.position.y = groundHeight + (this.config.height * 0.5)
        if (this.state.velocity.y < 0) this.state.velocity.y = 0
      }
    }
    
    // Update collision volume
    this.collisionVolume.position.copy(this.state.position)
  }

  /** Ground under the player, probed from feet + max step so roofs and upper floors are ignored. */
  private groundUnderPlayer(x: number, z: number): number {
    if (!this.collisionSystem.hasWorld()) return this.collisionSystem.getGroundHeight(x, z)
    const feet = this.state.position.y - this.config.height * 0.5
    return this.collisionSystem.getGroundHeight(x, z, feet + this.config.maxStepHeight)
  }

  /**
   * Physics against typed proxy colliders (CollisionWorld): the capsule is pushed
   * out of walls/props along their real surface normals (diagonal walls slide
   * correctly), and ground is probed downward from feet + maxStepHeight, which
   * gives step-up on stair treads and makes interiors / multi-floor buildings work.
   */
  private updatePhysicsWorld(deltaTime: number): void {
    const wasGrounded = this.state.onGround && this.state.velocity.y <= 0.5
    if (wasGrounded) this.walkWorld(deltaTime)
    else this.fallWorld(deltaTime)
    this.collisionVolume.position.copy(this.state.position)
  }

  private readonly _support = { y: -Infinity, normal: new THREE.Vector3(0, 1, 0), kind: 'terrain' }

  /**
   * Ground supporting the capsule footprint at (x, z): the centre probe, raised
   * by any ring sample (0.6·r forward/back/left/right) that sits clearly above
   * the centre's surface plane. On a continuous slope the ring lies on the plane
   * and the centre wins (no float); at a stair riser the forward sample sees the
   * next tread before the capsule reaches it (step-up), and going down the back
   * sample holds the capsule until its footprint clears the edge.
   */
  private footprintSupport(x: number, z: number, fromY: number, dirX: number, dirZ: number): typeof this._support {
    const out = this._support
    const c = this.collisionSystem.getGroundHit(x, z, fromY)
    if (!c) { out.y = -Infinity; out.normal.set(0, 1, 0); out.kind = 'none'; return out }
    out.y = c.y
    out.normal.copy(c.normal)
    out.kind = c.kind
    const n = out.normal
    const cy = c.y
    const ny = Math.max(n.y, 0.5)
    const r = this.config.radius * 0.6
    // The forward probe reaches just past the capsule: a sharp box edge (a
    // floor slab, a threshold) must be seen as support before the capsule's
    // rim touches it, or the wall pass blocks it and the step is never taken.
    const rFwd = this.config.radius + 0.05
    // forward, back, left, right
    const sx = [dirX, -dirX, -dirZ, dirZ]
    const sz = [dirZ, -dirZ, dirX, -dirX]
    for (let i = 0; i < 4; i++) {
      const ri = i === 0 ? rFwd : r
      const ox = sx[i] * ri, oz = sz[i] * ri
      const h = this.collisionSystem.getGroundHit(x + ox, z + oz, fromY)
      if (!h) continue
      const plane = cy - (n.x * ox + n.z * oz) / ny
      if (h.y > plane + 0.04 && h.y > out.y) {
        out.y = h.y
        out.kind = h.kind
      }
    }
    return out
  }

  /**
   * Grounded movement on the world path: kinematic, like engine character
   * controllers. Find the footprint support at the desired spot first (that is
   * the step-up / snap-down), then collide the capsule — lifted clear of the
   * support plane — against walls only.
   */
  private walkWorld(deltaTime: number): void {
    const v = this.state.velocity
    const pos = this.state.position
    const half = this.config.height * 0.5
    const feet = pos.y - half
    const fromY = feet + this.config.maxStepHeight
    if (v.y < 0) v.y = 0

    const hSpeed = Math.hypot(v.x, v.z)
    let dirX = 0, dirZ = 1
    if (hSpeed > 1e-4) { dirX = v.x / hSpeed; dirZ = v.z / hSpeed }
    else { const yaw = this.mesh?.rotation.y ?? 0; dirX = Math.sin(yaw); dirZ = Math.cos(yaw) }

    // Expected height if we just followed the current ground plane
    const n0 = this.groundNormal
    const planeDy = n0.y >= 0.5 ? -(n0.x * v.x + n0.z * v.z) / n0.y * deltaTime : 0
    const expectedY = pos.y + planeDy

    let x = pos.x + v.x * deltaTime
    let z = pos.z + v.z * deltaTime
    let sup = this.footprintSupport(x, z, fromY, dirX, dirZ)

    // Wall pass: capsule lifted so its round bottom clears the support plane
    const supY = Number.isFinite(sup.y) ? sup.y : feet
    const ny = Math.max(sup.normal.y, 0.5)
    const lift = this.config.radius * (1 / ny - 1) + 0.03
    this._tempNewPosition.set(x, Math.max(supY, feet - this.snapDistance(deltaTime)) + half + lift, z)
    const collision = this.collisionSystem.checkCollision('player', this._tempNewPosition)
    let wallHit = false
    if (collision.hasCollision && collision.normal.y < 0.5) {
      const n = collision.normal
      const hl = Math.hypot(n.x, n.z)
      x = collision.correctedPosition.x
      z = collision.correctedPosition.z
      if (hl > 1e-4) {
        const nx = n.x / hl, nz = n.z / hl
        const into = v.x * nx + v.z * nz
        if (into < 0) { v.x -= into * nx; v.z -= into * nz }
        wallHit = true
        this.registerWallContact(nx, nz, deltaTime)
      }
      sup = this.footprintSupport(x, z, fromY, dirX, dirZ)
    }
    if (!wallHit) this.decayPush(deltaTime)

    pos.x = x
    pos.z = z
    if (Number.isFinite(sup.y) && sup.y >= feet - this.snapDistance(deltaTime)) {
      pos.y = sup.y + half
      v.y = 0
      // Only discontinuities (step up / down) are eased visually; slopes are not
      this.stepSmoothOffset -= pos.y - expectedY
      this.groundNormal.copy(sup.normal)
      this.groundKind = sup.kind
      this.state.onGround = true
    } else {
      // Walked off an edge: keep height, gravity takes over next frame
      this.groundNormal.set(0, 1, 0)
      this.state.onGround = false
    }
  }

  /** Airborne movement on the world path: gravity, capsule push-out with slide, landing. */
  private fallWorld(deltaTime: number): void {
    const v = this.state.velocity
    const pos = this.state.position
    const half = this.config.height * 0.5

    v.y -= this.config.gravity * this.abilityMods.gravityScale * deltaTime
    if (v.y < -this.abilityMods.maxFallSpeed) v.y = -this.abilityMods.maxFallSpeed
    v.x *= this.config.airResistance
    v.z *= this.config.airResistance

    this._tempNewPosition.copy(pos).addScaledVector(v, deltaTime)
    const collision = this.collisionSystem.checkCollision('player', this._tempNewPosition)
    let wallHit = false
    if (collision.hasCollision) {
      const n = collision.normal
      pos.copy(collision.correctedPosition)
      // Remove the velocity component going into the contact (slide along it)
      const into = v.x * n.x + v.y * n.y + v.z * n.z
      if (into < 0) {
        v.x -= into * n.x
        v.y -= into * n.y
        v.z -= into * n.z
      }
      if (Math.abs(n.y) < 0.5) {
        wallHit = true
        this.registerWallContact(n.x, n.z, deltaTime)
      }
    } else {
      pos.copy(this._tempNewPosition)
    }
    if (!wallHit) this.decayPush(deltaTime)

    // Landing: any part of the footprint within groundCheckDistance (an edge counts)
    const feet = pos.y - half
    const hs = Math.hypot(v.x, v.z)
    const dx = hs > 1e-4 ? v.x / hs : 0
    const dz = hs > 1e-4 ? v.z / hs : 1
    const sup = this.footprintSupport(pos.x, pos.z, feet + this.config.maxStepHeight, dx, dz)
    const gap = feet - sup.y
    const grounded = v.y <= 0.5 && Number.isFinite(sup.y) && gap <= this.config.groundCheckDistance
    if (grounded) {
      pos.y = sup.y + half
      if (v.y < 0) v.y = 0
      this.groundNormal.copy(sup.normal)
      this.groundKind = sup.kind
    } else {
      this.groundNormal.set(0, 1, 0)
    }
    this.state.onGround = grounded
  }

  // ==========================================================================
  // WATER / SWIMMING
  // ==========================================================================

  private updateWaterState(): void {
    if (!this.waterSystem) {
      this.state.isSwimming = false
      return
    }
    const { x, z } = this.state.position
    const water = this.waterSystem.sample(x, z)
    if (!water) {
      this.state.isSwimming = false
      return
    }

    const terrain = this.collisionSystem.hasWorld()
      ? this.collisionSystem.getSeabedHeight(x, z, this.state.position.y + this.config.height)
      : this.collisionSystem.getSeabedHeight(x, z)
    const depth = water.meanY - terrain
    const feetY = this.state.position.y - this.config.height * 0.5

    if (this.state.isSwimming) {
      if (depth < this.config.swimExitDepth) this.state.isSwimming = false
    } else if (depth > this.config.swimEnterDepth && feetY < water.meanY + 0.3) {
      this.state.isSwimming = true
      this.state.isSprinting = false
      this.sprintTimer = 0
      this.state.velocity.y *= 0.3 // splash damping
    }
  }

  private updateSwimPhysics(deltaTime: number): void {
    const water = this.waterSystem?.sample(this.state.position.x, this.state.position.z)
    this.swimClock += deltaTime
    this.state.onGround = false
    this.state.canJump = false
    this.pushTimer = 0
    this.state.isPushing = false

    if (water) {
      const bob = this.state.isMoving ? 0 : this.waterSystem!.bobOffset(this.swimClock)
      const targetCenterY = water.surfaceY + bob - this.config.swimFloatDepth + this.config.height * 0.5
      const error = targetCenterY - this.state.position.y
      // Critically-damped-ish spring toward float height
      this.state.velocity.y += (error * this.config.buoyancy * this.config.buoyancy * 0.25 - this.state.velocity.y * this.config.buoyancy) * deltaTime
      this.state.velocity.y = THREE.MathUtils.clamp(this.state.velocity.y, -6, 6)
    }

    // Water drag on horizontal motion when there's no input
    if (!this.state.isMoving) {
      const drag = Math.exp(-3 * deltaTime)
      this.state.velocity.x *= drag
      this.state.velocity.z *= drag
    }

    this._tempNewPosition.copy(this.state.position).addScaledVector(this.state.velocity, deltaTime)
    // The ocean surface is a walkable floor for everyone else — let the swimmer sink below it.
    const collision = this.collisionSystem.withoutOceanFloor(
      () => this.collisionSystem.checkCollision('player', this._tempNewPosition)
    )
    if (collision.hasCollision) {
      this.state.position.copy(collision.correctedPosition)
      if (collision.normal.y > 0.2 && this.state.velocity.y < 0) this.state.velocity.y = 0
    } else {
      this.state.position.copy(this._tempNewPosition)
    }
    this.collisionVolume.position.copy(this.state.position)
  }

  // ==========================================================================
  // WALL BLOCKING / PUSH
  // ==========================================================================

  /**
   * The level collider is a baked heightmap, so walls and trees appear as very
   * steep ramps. Probe the terrain just ahead: if it rises faster than a
   * walkable slope (or higher than a step), cancel the into-wall velocity so the
   * player slides along it instead of climbing onto rooftops/canopies.
   */
  private applyWallBlocking(deltaTime: number): void {
    const vx = this.state.velocity.x
    const vz = this.state.velocity.z
    const hSpeed = Math.hypot(vx, vz)
    if (!this.state.onGround || !this.state.isMoving || hSpeed < 0.1) {
      this.decayPush(deltaTime)
      return
    }

    const dirX = vx / hSpeed
    const dirZ = vz / hSpeed
    const probe = this.config.radius + 0.15
    const px = this.state.position.x + dirX * probe
    const pz = this.state.position.z + dirZ * probe
    const feetY = this.state.position.y - this.config.height * 0.5
    const rise = this.collisionSystem.getGroundHeight(px, pz) - feetY

    const isWall = rise > this.config.maxStepHeight ||
      (rise > 0.25 && rise / probe > this.config.maxWalkableSlope)
    if (!isWall) {
      this.decayPush(deltaTime)
      return
    }

    const { x: nx, z: nz } = this.estimateWallNormal(px, pz, dirX, dirZ)

    // Remove the component of velocity going into the wall (slide along it)
    const into = vx * nx + vz * nz
    if (into < 0) {
      this.state.velocity.x -= into * nx
      this.state.velocity.z -= into * nz
    }
    this.registerWallContact(nx, nz, deltaTime, dirX, dirZ)
  }

  /** True when a ground correction lifted the capsule above what the ground under its centre allows. */
  private isSideStepUp(corrected: THREE.Vector3, candidate: THREE.Vector3): boolean {
    const lift = corrected.y - candidate.y
    if (lift <= 0.01) return false
    const centreY = this.collisionSystem.getGroundHeight(candidate.x, candidate.z) + this.config.height * 0.5
    return corrected.y > Math.max(candidate.y, centreY) + 0.05
  }

  private _wallNormal = new THREE.Vector3()

  /** Horizontal wall normal from the terrain gradient (falls back to -moveDir). */
  private estimateWallNormal(px: number, pz: number, dirX: number, dirZ: number): THREE.Vector3 {
    const e = 0.25
    const gx = this.collisionSystem.getGroundHeight(px + e, pz) - this.collisionSystem.getGroundHeight(px - e, pz)
    const gz = this.collisionSystem.getGroundHeight(px, pz + e) - this.collisionSystem.getGroundHeight(px, pz - e)
    const len = Math.hypot(gx, gz)
    if (len > 1e-4 && (-gx * dirX - gz * dirZ) / len < 0) {
      return this._wallNormal.set(-gx / len, 0, -gz / len)
    }
    return this._wallNormal.set(-dirX, 0, -dirZ)
  }

  /** Record a wall contact; pushing engages after a short, head-on hold. */
  private registerWallContact(nx: number, nz: number, deltaTime: number, dirX?: number, dirZ?: number): void {
    const len = Math.hypot(nx, nz)
    if (len < 1e-4 || !this.state.isMoving || !this.state.onGround) {
      this.decayPush(deltaTime)
      return
    }
    nx /= len
    nz /= len
    if (dirX === undefined || dirZ === undefined) {
      // Use the intended (input) direction — physical velocity was already clipped
      const h = Math.hypot(this.state.velocity.x, this.state.velocity.z)
      const facing = this.mesh ? this.mesh.rotation.y : 0
      dirX = h > 0.1 ? this.state.velocity.x / h : Math.sin(facing)
      dirZ = h > 0.1 ? this.state.velocity.z / h : Math.cos(facing)
    }
    const headOn = -(dirX * nx + dirZ * nz)
    if (headOn >= this.config.pushMinFacing) {
      this.wallNormal.set(nx, 0, nz)
      this.pushTimer = Math.min(this.pushTimer + Math.max(0, deltaTime), this.PUSH_ENGAGE_TIME * 2)
      this.state.isPushing = this.pushTimer >= this.PUSH_ENGAGE_TIME
    } else {
      this.decayPush(deltaTime)
    }
  }

  private decayPush(deltaTime: number): void {
    this.pushTimer = Math.min(this.PUSH_ENGAGE_TIME * 2, Math.max(0, this.pushTimer - Math.max(0, deltaTime) * 2))
    if (this.pushTimer < this.PUSH_ENGAGE_TIME * 0.5) this.state.isPushing = false
  }

  private updateVisuals(): void {
    if (!this.mesh) return // Guard against uninitialized mesh

    // Climb hint — show when standing near a climbable ledge
    if (this.climbHintEl && this.climbSystem && this.state.onGround) {
      const yaw = this.mesh.rotation.y
      const facingDir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
      const feetY = this.state.position.y - this.config.height * 0.5
      const playerFeet = new THREE.Vector3(this.state.position.x, feetY, this.state.position.z)
      const canClimb = this.climbSystem.checkClimbable(playerFeet, facingDir, this.config.radius, this.config.height, this.config.maxStepHeight)
      this.climbHintEl.style.display = canClimb ? 'block' : 'none'
    } else if (this.climbHintEl) {
      this.climbHintEl.style.display = 'none'
    }

    // Update mesh position
    // state.position = capsule center. Place mesh origin at capsuleBottom.
    // UAL animations are authored with feet at y=0 relative to skeleton root,
    // so capsuleBottom = ground level = correct mesh origin placement.
    this.mesh.position.set(
      this.state.position.x,
      this.state.position.y - this.config.height / 2 - this.meshGroundOffset - this.abilityMods.sinkOffset + this.stepSmoothOffset,
      this.state.position.z,
    )

    this.updateNavigationMarker()
    
    // Rotate player mesh to face movement direction (smooth turn)
    const vx = this.state.velocity.x
    const vz = this.state.velocity.z
    const horizontalSpeed = Math.sqrt(vx * vx + vz * vz)

    if (this.forcedFacingTarget) {
      const toTarget = this.forcedFacingTarget.clone().sub(this.mesh.position)
      toTarget.y = 0
      if (toTarget.lengthSq() > 0.0001) {
        this.mesh.rotation.y = Math.atan2(toTarget.x, toTarget.z)
      }
    } else if (this.state.isPushing || horizontalSpeed > 0.5) {
      // Face into the wall while pushing, otherwise along the velocity
      const targetYaw = this.state.isPushing
        ? Math.atan2(-this.wallNormal.x, -this.wallNormal.z)
        : Math.atan2(vx, vz)
      // Smoothly interpolate current rotation toward target
      let currentYaw = this.mesh.rotation.y
      // Shortest-arc delta
      let delta = targetYaw - currentYaw
      // Wrap delta to [-PI, PI]
      delta = ((delta + Math.PI) % (Math.PI * 2)) - Math.PI
      if (delta < -Math.PI) delta += Math.PI * 2
      // Turn speed (radians per second) — higher = snappier
      const turnSpeed = 12.0
      const maxStep = turnSpeed * (1 / 60) // approximate per-frame step
      if (Math.abs(delta) > maxStep) {
        currentYaw += Math.sign(delta) * maxStep
      } else {
        currentYaw = targetYaw
      }
      this.mesh.rotation.y = currentYaw
    }
    // When not moving, keep the last facing direction (don't snap to camera)
    
    // Update debug wireframe
    if (this.debugWireframe) {
      this.debugWireframe.position.copy(this.state.position)
    }
  }

  private updateCamera(deltaTime: number): void {
    // Update camera position through camera manager
    // Follow the smoothed body height so stairs don't jolt the camera
    this._camPos.copy(this.state.position)
    this._camPos.y += this.stepSmoothOffset
    this.cameraManager.setPlayerPosition(this._camPos)

    const usingTouchLook = this.touchState.activeLookTouch !== null

    if (usingTouchLook) {
      // Touch path: lastLookDelta is pixel-accurate and already accumulated since
      // the last render frame — do NOT multiply by deltaTime (that introduces
      // frame-rate-dependent stiffness on high-refresh-rate phones).
      const rawX = this.touchState.lastLookDelta.x
      const rawY = this.touchState.lastLookDelta.y
      if (Math.abs(rawX) > 0.5 || Math.abs(rawY) > 0.5) {
        this.cameraManager.updatePlayerCameraFromTouch(rawX, rawY)
        this.touchCameraVelocity.set(rawX, rawY) // save for inertia after lift
      }
      this.touchState.lastLookDelta.set(0, 0)
      if (this.input.analogCamera) this.input.analogCamera.set(0, 0)
    } else {
      // Gamepad path: the stick is a rate (already radially deadzoned in InputSystem).
      // Called every frame so the eased look velocity settles (GamepadLook).
      const cam = this.input.analogCamera
      this.cameraManager.updatePlayerCameraFromGamepad(cam?.x ?? 0, cam?.y ?? 0, deltaTime)

      // Touch inertia: continue rotating after finger lifts with exponential decay
      if (this.touchCameraVelocity.lengthSq() > 0.25) {
        this.cameraManager.updatePlayerCameraFromTouch(
          this.touchCameraVelocity.x,
          this.touchCameraVelocity.y,
        )
        this.touchCameraVelocity.multiplyScalar(0.82)
        if (this.touchCameraVelocity.lengthSq() < 0.25) {
          this.touchCameraVelocity.set(0, 0)
        }
      }
    }
  }

  // ============================================================================
  // PUBLIC METHODS
  // ============================================================================

  /**
   * Clear all held key states and reset derived input flags.
   * Call this after dismissing any modal overlay (pause, menu, etc.) to
   * prevent the key that closed the overlay from also triggering a jump or
   * attack on the first movement frame.
   */
  public flushKeys(): void {
    this.keyStates.clear()
    this.virtualJumpPressed = false
    this.virtualAttackPressed = false
    this.updateInputState()
  }

  public setPosition(position: THREE.Vector3): void {
    this.state.position.copy(position)
    this.state.velocity.set(0, 0, 0)
    this.stepSmoothOffset = 0
    this.stepSmoothVel = 0
    this.airTime = 0
    this.sinceLaunch = Infinity
    this.state.isMoving = false
    this.state.isRunning = false
    this.collisionVolume.position.copy(position)
    this.collisionSystem.updatePlayerPosition(position)
    
    // Update mesh position
    const meshPosition = position.clone()
    meshPosition.y -= this.config.height / 2
    this.mesh.position.copy(meshPosition)
    
    // Update debug wireframe
    if (this.debugWireframe) {
      this.debugWireframe.position.copy(position)
    }
    
    // Update camera
    this.cameraManager.setPlayerPosition(position)
    
    logger.debug(LogModule.PLAYER, `Position set to (${position.x.toFixed(2)}, ${position.y.toFixed(2)}, ${position.z.toFixed(2)})`)
  }

  public getPosition(): THREE.Vector3 {
    return this.state.position.clone()
  }

  public getVelocity(): THREE.Vector3 {
    return this.state.velocity.clone()
  }

  public getMesh(): THREE.Mesh {
    return this.mesh
  }

  public getFacingYaw(): number {
    return this.mesh.rotation.y
  }

  /** Snap the facing (save restore / teleports). */
  public setFacingYaw(yaw: number): void {
    if (this.mesh) this.mesh.rotation.y = yaw
  }

  public getCollisionVolume(): CollisionVolume {
    return this.collisionVolume
  }

  public isOnGround(): boolean {
    return this.state.onGround
  }

  /**
   * Grounded for animation / IK purposes: true while on the ground and for a
   * short grace (coyote) time after leaving it, unless the player was launched.
   */
  public getLocomotionGrounded(): boolean {
    if (this.state.isSwimming) return false
    if (this.state.onGround) return true
    if (this.sinceLaunch < this.airTime + 1e-3) return false
    return this.airTime < this.groundGraceTime
  }

  /** Seconds since the capsule left the ground (0 while grounded). */
  public getAirTime(): number {
    return this.airTime
  }

  /** True shortly after an auto-jump / climb impulse. */
  public wasLaunchedRecently(window = 0.5): boolean {
    return this.sinceLaunch < window
  }

  /** Visual body height offset (stair smoothing), added to the mesh and camera Y. */
  public getStepSmoothOffset(): number {
    return this.stepSmoothOffset
  }

  /** Last ground normal under the player (up when airborne). */
  public getGroundNormal(): THREE.Vector3 {
    return this.groundNormal
  }

  public getGroundKind(): string {
    return this.groundKind
  }

  public isMoving(): boolean {
    return this.state.isMoving
  }

  public isRunning(): boolean {
    return this.state.isRunning
  }

  public isSwimming(): boolean {
    return this.state.isSwimming
  }

  public isPushing(): boolean {
    return this.state.isPushing
  }

  /** Movement/visual modifiers driven by field abilities (Hover, Sand, Cloak). */
  private abilityMods = { gravityScale: 1, maxFallSpeed: Infinity, speedScale: 1, sinkOffset: 0, opacity: 1 }
  private abilityOpacityApplied = 1

  public setAbilityModifiers(mods: { gravityScale: number; maxFallSpeed: number; speedScale: number; sinkOffset: number; opacity: number }): void {
    this.abilityMods = { ...mods }
    if (mods.opacity !== this.abilityOpacityApplied) {
      this.abilityOpacityApplied = mods.opacity
      const translucent = mods.opacity < 0.999
      this.mesh?.traverse(obj => {
        const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
        if (!mat) return
        for (const m of Array.isArray(mat) ? mat : [mat]) {
          if (m.userData.abilityBaseOpacity === undefined) {
            m.userData.abilityBaseOpacity = m.opacity
            m.userData.abilityBaseTransparent = m.transparent
          }
          m.opacity = m.userData.abilityBaseOpacity * mods.opacity
          m.transparent = translucent || m.userData.abilityBaseTransparent
          m.needsUpdate = true
        }
      })
    }
  }

  /** Enable swimming/floating in registered water volumes. */
  public setWaterSystem(system: WaterSystem): void {
    this.waterSystem = system
  }

  public isSprinting(): boolean {
    return this.state.isSprinting
  }

  /** Called once per footstep (same cadence as the footstep SFX). */
  public setStepListener(cb: (() => void) | null): void {
    this.stepListener = cb
  }

  /** Late-bind the SoundSystem so footsteps and UI SFX play in-world. */
  public setSoundSystem(sound: SoundSystem): void {
    this.soundSystem = sound
  }

  /** Provide NPC system so tap-to-navigate can detect and follow NPCs. */
  public setNPCSystem(system: NPCSystem): void {
    this.npcSystem = system
  }

  /** Provide object manager so tap-to-navigate can detect special scene objects. */
  public setObjectManager(manager: ObjectManager): void {
    this.objectManager = manager
  }

  /** Late-bind the dialogue manager so the action button becomes contextual. */
  public setDialogueManager(dm: DialogueManager): void {
    this.dialogueManager = dm
  }

  public setBattleManager(battleManager: BattleSystem): void {
    this.battleManager = battleManager
  }

  /** World item pickup — last in the contextual confirm chain (after battle and dialogue). */
  public setPickupManager(manager: { handleActionButton(source: InputTraceSource): boolean }): void {
    this.pickupManager = manager
  }

  /** Jump spots (JumpSpotSystem) — the very last link of the contextual confirm chain. */
  public setJumpManager(manager: { handleActionButton(source: InputTraceSource): boolean }): void {
    this.jumpManager = manager
  }

  /** Provide the ClimbSystem so the player auto-climbs ledges they push toward. */
  public setClimbSystem(system: ClimbSystem): void {
    this.climbSystem = system
    this.buildClimbHintUI()
  }

  private buildClimbHintUI(): void {
    if (this.climbHintEl) return
    const el = document.createElement('div')
    el.id = 'climb-hint'
    el.style.cssText =
      'position:fixed;top:calc(64px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);' +
      'color:#ffe0a0;font-family:"Courier New",monospace;font-size:14px;letter-spacing:2px;' +
      'text-shadow:0 2px 8px rgba(0,0,0,0.9);pointer-events:none;z-index:9900;display:none;'
    el.textContent = '▲ HOLD TOWARD LEDGE TO CLIMB'
    document.body.appendChild(el)
    this.climbHintEl = el
  }

  private tryClimb(): void {
    if (!this.climbSystem) return
    if (!this.state.onGround) return

    // Derive facing direction from mesh yaw
    const yaw = this.mesh?.rotation.y ?? 0
    const facingDir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))

    const feetY = this.state.position.y - this.config.height * 0.5
    const playerFeet = new THREE.Vector3(
      this.state.position.x,
      feetY,
      this.state.position.z,
    )

    const climbInfo = this.climbSystem.checkClimbable(
      playerFeet,
      facingDir,
      this.config.radius,
      this.config.height,
      this.config.maxStepHeight,
    )
    if (!climbInfo) return

    const impulse = this.climbSystem.getClimbImpulse(
      playerFeet,
      climbInfo,
      this.config.gravity,
      3.5,
    )
    this.state.velocity.x = impulse.x
    this.state.velocity.y = impulse.y
    this.state.velocity.z = impulse.z
    this.state.onGround = false
    this.state.canJump = false
    this.climbConsumedThisPress = true
    this.markLaunched()
  }

  public setForcedFacingTarget(target: THREE.Vector3): void {
    this.forcedFacingTarget = target.clone()
  }

  public clearForcedFacingTarget(): void {
    this.forcedFacingTarget = null
  }

  /** Lock movement (field cast animation). Facing can still be set with faceTowards(). */
  public setCastLock(locked: boolean): void {
    this.castLock = locked
  }

  /** Turn the player mesh to face `point` immediately (XZ only). */
  public faceTowards(point: THREE.Vector3): void {
    const dx = point.x - this.mesh.position.x
    const dz = point.z - this.mesh.position.z
    if (dx * dx + dz * dz > 0.0001) this.mesh.rotation.y = Math.atan2(dx, dz)
  }

  public getConfig(): PlayerConfig {
    return { ...this.config }
  }

  public updateConfig(config: Partial<PlayerConfig>): void {
    this.config = { ...this.config, ...config }
    
    // Update collision volume if dimensions changed
    if ((config.radius !== undefined || config.height !== undefined) && this.collisionVolume?.dimensions) {
      this.collisionVolume.dimensions.set(
        this.config.radius,
        this.config.height,
        0
      )
    }
    
    logger.debug(LogModule.PLAYER, 'Player config updated')
  }

  public setDebugVisible(visible: boolean): void {
    this.isDebugVisible = visible
    if (this.debugWireframe) {
      this.debugWireframe.visible = visible
    }
    logger.debug(LogModule.PLAYER, `Debug wireframe ${visible ? 'shown' : 'hidden'}`)
  }

  public isDebugWireframeVisible(): boolean {
    return this.isDebugVisible
  }

  public setMeshGroundOffset(offset: number): void {
    this.meshGroundOffset = offset
    logger.info(LogModule.PLAYER, `Mesh ground offset set to ${offset.toFixed(3)}`)
  }

  public getMeshGroundOffset(): number {
    return this.meshGroundOffset
  }

  public getStatus(): object {
    return {
      position: this.state.position.toArray(),
      velocity: this.state.velocity.toArray(),
      onGround: this.state.onGround,
      canJump: this.state.canJump,
      isMoving: this.state.isMoving,
      isRunning: this.state.isRunning,
      input: { ...this.input },
      config: this.getConfig()
    }
  }

  public getInputState(): any {
    return {
      forward: this.input.forward,
      backward: this.input.backward,
      left: this.input.left,
      right: this.input.right,
      jump: this.input.jump,
      attack: this.input.attack,
      run: this.input.run,
      mouseX: 0, // Mouse input would need to be tracked separately
      mouseY: 0,
      mouseLeft: false,
      mouseRight: false
    }
  }

  // ============================================================================
  // POSE CYCLING SYSTEM
  // ============================================================================

  /** Pose definitions – each entry maps bone names to Euler rotations (degrees). */
  private static readonly POSE_DEFINITIONS: Array<{
    name: string
    bones: Record<string, { rx?: number, ry?: number, rz?: number }>
  }> = [
    {
      name: 'T-Pose',
      bones: {
        'DEF-upper_arm.L': { rz: 0, rx: 0, ry: 0 },
        'DEF-upper_arm.R': { rz: 0, rx: 0, ry: 0 },
        'DEF-forearm.L':   { rz: 0, rx: 0, ry: 0 },
        'DEF-forearm.R':   { rz: 0, rx: 0, ry: 0 },
        'DEF-thigh.L':     { rx: 0, ry: 0, rz: 0 },
        'DEF-thigh.R':     { rx: 0, ry: 0, rz: 0 },
        'DEF-shin.L':      { rx: 0 },
        'DEF-shin.R':      { rx: 0 },
        'DEF-spine.003':   { rx: 0 },
        'DEF-spine.006':   { rx: 0 },
      }
    },
    {
      name: 'Arms Up',
      bones: {
        'DEF-upper_arm.L': { rz: 60, rx: -45 },
        'DEF-upper_arm.R': { rz: -60, rx: -45 },
        'DEF-forearm.L':   { rx: -30 },
        'DEF-forearm.R':   { rx: -30 },
        'DEF-spine.003':   { rx: -10 },
        'DEF-spine.006':   { rx: -15 },
      }
    },
    {
      name: 'Hands on Hips',
      bones: {
        'DEF-upper_arm.L': { rz: 35, rx: 20, ry: -30 },
        'DEF-upper_arm.R': { rz: -35, rx: 20, ry: 30 },
        'DEF-forearm.L':   { rx: -80, ry: 15 },
        'DEF-forearm.R':   { rx: -80, ry: -15 },
        'DEF-spine.003':   { rx: 5 },
      }
    },
    {
      name: 'Sitting',
      bones: {
        'DEF-thigh.L':     { rx: -90 },
        'DEF-thigh.R':     { rx: -90 },
        'DEF-shin.L':      { rx: 90 },
        'DEF-shin.R':      { rx: 90 },
        'DEF-upper_arm.L': { rz: 20, rx: -30 },
        'DEF-upper_arm.R': { rz: -20, rx: -30 },
        'DEF-forearm.L':   { rx: -50 },
        'DEF-forearm.R':   { rx: -50 },
      }
    },
    {
      name: 'Wave',
      bones: {
        'DEF-upper_arm.R': { rz: -80, rx: -60 },
        'DEF-forearm.R':   { rx: -90 },
        'DEF-hand.R':      { rz: -20 },
        'DEF-upper_arm.L': { rz: 15 },
        'DEF-spine.003':   { rx: -5 },
        'DEF-spine.006':   { rx: -10, ry: -5 },
      }
    },
    {
      name: 'Fighter',
      bones: {
        'DEF-upper_arm.L': { rz: 50, rx: -40, ry: -20 },
        'DEF-upper_arm.R': { rz: -45, rx: -50, ry: 20 },
        'DEF-forearm.L':   { rx: -110 },
        'DEF-forearm.R':   { rx: -100 },
        'DEF-thigh.L':     { rx: -15, rz: 10 },
        'DEF-thigh.R':     { rx: -10, rz: -15 },
        'DEF-shin.L':      { rx: 20 },
        'DEF-shin.R':      { rx: 15 },
        'DEF-spine.003':   { rx: -10, ry: 15 },
        'DEF-spine.006':   { rx: -5 },
      }
    },
    {
      name: 'Crouch',
      bones: {
        'DEF-thigh.L':     { rx: -60, rz: 15 },
        'DEF-thigh.R':     { rx: -60, rz: -15 },
        'DEF-shin.L':      { rx: 100 },
        'DEF-shin.R':      { rx: 100 },
        'DEF-spine.001':   { rx: 20 },
        'DEF-spine.003':   { rx: 15 },
        'DEF-upper_arm.L': { rz: 25, rx: -20 },
        'DEF-upper_arm.R': { rz: -25, rx: -20 },
        'DEF-forearm.L':   { rx: -40 },
        'DEF-forearm.R':   { rx: -40 },
      }
    },
  ]

  /**
   * Store the rest-pose quaternion of every bone so we can revert later.
   */
  private initializePoses(): void {
    if (this.posesInitialized || !this.mesh) return

    this.mesh.traverse((child) => {
      if ((child as THREE.Bone).isBone) {
        this.restPoseQuaternions.set(child.name, child.quaternion.clone())
      }
    })

    if (this.restPoseQuaternions.size > 0) {
      this.posesInitialized = true
      logger.info(LogModule.PLAYER, `Pose system initialised – ${this.restPoseQuaternions.size} bones cached`)
    }
  }

  /**
   * Apply a pose by index, or revert to rest pose when index === -1.
   */
  private applyPose(index: number): void {
    if (!this.posesInitialized) this.initializePoses()
    if (!this.posesInitialized) return // still no bones

    // First restore every bone to its rest quaternion
    this.mesh.traverse((child) => {
      if ((child as THREE.Bone).isBone) {
        const rest = this.restPoseQuaternions.get(child.name)
        if (rest) child.quaternion.copy(rest)
      }
    })

    if (index < 0 || index >= PlayerController.POSE_DEFINITIONS.length) return // rest pose

    const poseDef = PlayerController.POSE_DEFINITIONS[index]
    const DEG2RAD = Math.PI / 180

    this.mesh.traverse((child) => {
      if ((child as THREE.Bone).isBone && poseDef.bones[child.name]) {
        const override = poseDef.bones[child.name]
        const euler = new THREE.Euler(
          (override.rx ?? 0) * DEG2RAD,
          (override.ry ?? 0) * DEG2RAD,
          (override.rz ?? 0) * DEG2RAD,
          'XYZ'
        )
        // Compose: rest * override
        const rest = this.restPoseQuaternions.get(child.name)!
        const overrideQuat = new THREE.Quaternion().setFromEuler(euler)
        child.quaternion.copy(rest).multiply(overrideQuat)
      }
    })
  }

  /**
   * Cycle to the next pose. Wraps back to rest pose after the last named pose.
   */
  public cyclePose(): string {
    if (!this.posesInitialized) this.initializePoses()

    this.currentPoseIndex++
    if (this.currentPoseIndex >= PlayerController.POSE_DEFINITIONS.length) {
      this.currentPoseIndex = -1 // back to rest
    }

    this.applyPose(this.currentPoseIndex)

    const name = this.currentPoseIndex >= 0
      ? PlayerController.POSE_DEFINITIONS[this.currentPoseIndex].name
      : 'Rest Pose'

    logger.info(LogModule.PLAYER, `Pose: ${name}`)
    return name
  }

  /**
   * Get the name of the currently active pose.
   */
  public getCurrentPoseName(): string {
    if (this.currentPoseIndex < 0) return 'Rest Pose'
    return PlayerController.POSE_DEFINITIONS[this.currentPoseIndex].name
  }

  public setVirtualJumpPressed(pressed: boolean): void {
    this.virtualJumpPressed = pressed
    traceInputCommand({ source: 'touch', target: 'player', command: 'virtual-confirm', result: pressed ? 'received' : 'released' })
    this.updateInputState()
  }

  public setVirtualAttackPressed(pressed: boolean): void {
    this.virtualAttackPressed = pressed
    traceInputCommand({ source: 'touch', target: 'player', command: 'virtual-attack', result: pressed ? 'received' : 'released' })
    this.updateInputState()
  }

  private getConfirmInputSource(): InputTraceSource {
    if (this.virtualJumpPressed) return 'touch'
    if (this.keyStates.get('KeyK') || this.keyStates.get('Enter') || this.keyStates.get('NumpadEnter')) return 'keyboard'
    if (this.gamepadInput.jump) return 'gamepad'
    return 'system'
  }

  private getAttackInputSource(): InputTraceSource {
    if (this.virtualAttackPressed) return 'touch'
    if (this.keyStates.get('KeyL')) return 'keyboard'
    if (this.gamepadInput.action) return 'gamepad'
    return 'system'
  }

  public isRangedModeEnabled(): boolean {
    return false
  }

  public setRangedModeEnabled(_enabled: boolean): void {
    // Ranged mode toggle — currently a stub
  }

  public triggerFleeFromCurrentTarget(): void {
    // Flee action — currently a stub
  }

  public triggerGrabCurrentTarget(): void {
    // Grab action — currently a stub
  }

  public dispose(): void {
    // Remove from collision system
    this.collisionSystem.unregisterObject('player')
    
    // Remove from scene
    this.scene.remove(this.mesh)
    if (this.debugWireframe) {
      this.scene.remove(this.debugWireframe)
    }
    
    // Remove event listeners
    document.removeEventListener('keydown', this.boundKeyDown)
    document.removeEventListener('keyup', this.boundKeyUp)
    
    // Dispose geometries and materials
    this.mesh.geometry.dispose()
    if (Array.isArray(this.mesh.material)) {
      this.mesh.material.forEach(mat => mat.dispose())
    } else {
      this.mesh.material.dispose()
    }
    
    logger.info(LogModule.PLAYER, 'PlayerController disposed')
  }
} 