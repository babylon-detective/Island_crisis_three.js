import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { BattleCameraController } from './BattleCameraController'
import { GAMEPAD_LOOK } from './GamepadLook'
import { CameraOcclusion, type OcclusionActor, type ShotSolution } from './CameraOcclusion'
import type { BattleShotType, BattleCameraShot } from './BattleCameraController'
import { CameraRigSystem } from './camera/CameraRigSystem'
import type { CameraPose, CameraSpaceDef } from './camera/CameraRigTypes'
import cameraRigsConfig from '../config/camera-rigs.json'

/** The player position is the capsule centre; rigs work from the feet. */
const PLAYER_HALF_HEIGHT = 0.9

export type CameraMode = 'thirdperson' | 'dialogue' | 'battle' | 'menu'
type InternalCameraMode = CameraMode | 'freeview'

export type { BattleShotType, BattleCameraShot }

export interface CameraConfig {
  fov: number
  near: number
  far: number
  position: THREE.Vector3
  target?: THREE.Vector3
}

export interface PlayerCameraConfig extends CameraConfig {
  height: number
  mouseSensitivity: number
  smoothing: number
}

// ============================================================================
// CAMERA MANAGER CONFIGURATION
// ============================================================================
export interface CameraManagerConfig {
  // Default states
  defaultMode: CameraMode
  defaultZoom: number

  // Free View camera (debug orbital camera)
  freeViewCamera: {
    fov: number
    position: THREE.Vector3
    targetHeight: number
  }

  // Player controls
  playerControls: {
    height: number
  }

  // Spotlight
  spotlight: {
    enabled: boolean
    intensity: number
    angle: number
    penumbra: number
    decay: number
    distance: number
    height: number
    offset: number
  }

  // Transitions
  transitionDuration: number

  // Third-person camera configuration
  thirdPerson: {
    distance: number
    height: number
    lookAtHeight: number
    fov: number
    smoothing: number
    rotationSmoothing: number
    pitchMin: number
    pitchMax: number
    sensitivity: number
    collisionEnabled: boolean
    collisionPadding: number
  }
}

// Default configuration
const DEFAULT_CAMERA_CONFIG: CameraManagerConfig = {
  defaultMode: 'thirdperson',
  defaultZoom: 2,

  freeViewCamera: {
    fov: 75,
    position: new THREE.Vector3(0.138, 1.716, -1.884),
    targetHeight: 2,
  },

  playerControls: {
    height: 1.8,
  },

  spotlight: {
    enabled: true,
    // Night lantern-like pool: warm, contained, never blows out (the custom
    // shaders cap its contribution; penumbra = fraction of the cone that fades)
    intensity: 1.6,
    angle: 14 * (Math.PI / 180),
    penumbra: 0.5,
    decay: 1,
    distance: 173,
    height: 25,
    offset: -0.5,
  },

  transitionDuration: 1.0,

  thirdPerson: {
    distance: 6,
    height: 2.5,
    lookAtHeight: 1.2,
    fov: 60,
    smoothing: 0.08,
    rotationSmoothing: 0.12,
    pitchMin: -Math.PI / 6,
    pitchMax: Math.PI / 3,
    sensitivity: 0.003,
    collisionEnabled: true,
    collisionPadding: 0.3,
  },
}

export class CameraManager {
  private scene: THREE.Scene
  private renderer: THREE.WebGLRenderer
  private container: HTMLElement
  private config: CameraManagerConfig

  // Cameras
  private freeViewCamera!: THREE.PerspectiveCamera
  private thirdPersonCamera!: THREE.PerspectiveCamera
  private dialogueCamera!: THREE.PerspectiveCamera
  private battleCamera!: THREE.PerspectiveCamera
  private menuCamera!: THREE.PerspectiveCamera
  private currentCamera!: THREE.Camera
  private currentMode: InternalCameraMode

  // Third-person orbit state
  private tpYaw: number = 0
  private tpPitch: number = 0.3
  /** Field-ability lock sweep (aimAt): eased yaw/pitch toward a target; any look input cancels it. */
  private aimSweep: { fromYaw: number; toYaw: number; fromPitch: number; toPitch: number; t: number; dur: number; lastYaw: number; lastPitch: number } | null = null
  /** Eased right-stick angular velocity (rad/s) and full-tilt hold time — GamepadLook. */
  private gpLookVel = new THREE.Vector2()
  private gpFullTiltTime = 0
  private tpCurrentPos: THREE.Vector3 = new THREE.Vector3()
  private tpCurrentLookAt: THREE.Vector3 = new THREE.Vector3()
  private tpInitialised: boolean = false
  private touchLookActive: boolean = false

  /** Indoors / outdoors, and the directed indoor cameras (docs/CAMERA_RIGS.md). */
  public readonly rigs = new CameraRigSystem(
    (cameraRigsConfig as unknown as { spaces: CameraSpaceDef[] }).spaces,
    (from, dir, max) => this.clearDistance(from, dir, max),
  )
  private readonly rigFeet = new THREE.Vector3()

  // Player spotlight
  private playerSpotlight: THREE.SpotLight | null = null
  private spotlightNightFactor: number = 1

  // Land system reference
  private landSystem: any = null

  // Player visual representation
  private playerMesh: THREE.Object3D | null = null
  private playerMeshHiddenReasons: Set<string> = new Set()

  // Camera collision
  private cameraRaycaster: THREE.Raycaster = new THREE.Raycaster()
  private collisionMeshes: THREE.Object3D[] = []
  /** Dialogue / battle shot occlusion (same level meshes as the field camera, plus characters). */
  private occlusion: CameraOcclusion = new CameraOcclusion(() => this.collisionMeshes)

  // Dialogue camera state
  private priorMode: InternalCameraMode = 'thirdperson'
  private dialogueTargetPos: THREE.Vector3 = new THREE.Vector3()
  private dialogueTargetLookAt: THREE.Vector3 = new THREE.Vector3()
  /** Where the dialogue camera currently looks (tween start for NPC-to-NPC sweeps). */
  private dialogueLookAtCurrent: THREE.Vector3 = new THREE.Vector3()
  /** Active NPC-to-NPC sweep (cluster ◀▶ during dialogue). */
  private dialogueSweep: {
    fromPos: THREE.Vector3; fromLookAt: THREE.Vector3; elapsed: number; duration: number
  } | null = null
  /** Seconds for the dialogue target-change sweep (debug-tunable). */
  public dialogueSweepDuration = 0.5
  /** Subjects and exclusions of the current dialogue shot (occlusion checks). */
  private dialogueSubjects: THREE.Vector3[] = []
  private dialogueExclude: string[] = []
  private dialogueRecheckTimer = 0
  /** Scripted scenes (party skits) keep the player visible: they speak too. */
  private dialogueShowPlayer = false
  private lastDialogueSolution: ShotSolution | null = null

  /** Tunable dialogue camera parameters (exposed via Debug GUI). */
  public dialogueCameraParams = {
    frontDist: 3.5,
    bodyCenter: 0.9,
    fov: 50,
  }
  private dialogueFadeOverlay: HTMLDivElement | null = null
  private dialogueFading: boolean = false
  private pendingFadeRequest: { halfDuration: number; onMidFade: () => void; label: string } | null = null
  private gameplayMode: InternalCameraMode = 'thirdperson'
  private modalRecoveryCallback: ((reason: string) => void) | null = null

  // Battle camera controller
  private battleCameraController: BattleCameraController

  // Debug freeview controls (OrbitControls)
  private orbitControls!: OrbitControls

  // Player camera properties
  private playerPosition: THREE.Vector3 = new THREE.Vector3(0, 5, 0)
  private previousPlayerPosition: THREE.Vector3 = new THREE.Vector3(0, 5, 0)
  private playerHeight: number

  // Orbit camera tracking (freeview debug)
  private orbitCameraOffset: THREE.Vector3 | null = null

  // Mouse tracking
  private lastMouseX: number | null = null
  /** Desktop mouse look: on by default, off after Esc releases the pointer, back on with a click. */
  private mouseLookEnabled = true
  private lastMouseY: number | null = null

  // Transition properties
  private isTransitioning: boolean = false
  private transitionDuration: number
  private transitionStart: number = 0
  private transitionFromPosition: THREE.Vector3 = new THREE.Vector3()
  private transitionFromRotation: THREE.Euler = new THREE.Euler()
  private transitionToPosition: THREE.Vector3 = new THREE.Vector3()
  private transitionToRotation: THREE.Euler = new THREE.Euler()

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    container: HTMLElement,
    config: Partial<CameraManagerConfig> = {},
  ) {
    this.scene = scene
    this.renderer = renderer
    this.container = container

    this.config = this.mergeConfig(DEFAULT_CAMERA_CONFIG, config)

    this.currentMode = this.config.defaultMode
    this.playerHeight = this.config.playerControls.height
    this.transitionDuration = this.config.transitionDuration

    this.initializeCameras()
    this.battleCameraController = new BattleCameraController(this.battleCamera)
    this.battleCameraController.setOcclusion(this.occlusion)
    this.initializeControls()
    this.initializePlayerSpotlight()
    this.setupEventListeners()

    console.log(`📷 CameraManager initialized - Mode: ${this.currentMode}`)
  }

  // ============================================================================
  // CONFIGURATION
  // ============================================================================

  private mergeConfig(
    defaults: CameraManagerConfig,
    overrides: Partial<CameraManagerConfig>,
  ): CameraManagerConfig {
    return {
      ...defaults,
      ...overrides,
      freeViewCamera: { ...defaults.freeViewCamera, ...overrides.freeViewCamera },
      playerControls: { ...defaults.playerControls, ...overrides.playerControls },
      spotlight: { ...defaults.spotlight, ...overrides.spotlight },
      thirdPerson: { ...defaults.thirdPerson, ...overrides.thirdPerson },
    }
  }

  public getConfig(): CameraManagerConfig {
    return { ...this.config }
  }

  public updateConfig(updates: Partial<CameraManagerConfig>): void {
    this.config = this.mergeConfig(this.config, updates)
    console.log('📷 Camera configuration updated', updates)
  }

  // ============================================================================
  // INITIALIZATION
  // ============================================================================

  private initializeCameras(): void {
    const aspect = window.innerWidth / window.innerHeight

    // Free View Camera (debug-only orbital camera)
    this.freeViewCamera = new THREE.PerspectiveCamera(
      this.config.freeViewCamera.fov,
      aspect,
      0.1,
      1000,
    )
    this.freeViewCamera.position.copy(this.config.freeViewCamera.position)
    this.freeViewCamera.name = 'FreeViewCamera'

    // Third-Person Action Camera (primary gameplay camera)
    this.thirdPersonCamera = new THREE.PerspectiveCamera(
      this.config.thirdPerson.fov,
      aspect,
      0.1,
      1000,
    )
    this.thirdPersonCamera.position.copy(this.playerPosition)
    this.thirdPersonCamera.position.y += this.config.thirdPerson.height
    this.thirdPersonCamera.position.z -= this.config.thirdPerson.distance
    this.thirdPersonCamera.name = 'ThirdPersonCamera'

    // Dialogue Camera (static frontal NPC shot)
    this.dialogueCamera = new THREE.PerspectiveCamera(50, aspect, 0.1, 1000)
    this.dialogueCamera.name = 'DialogueCamera'

    // Battle Camera (dynamic cinematic camera)
    this.battleCamera = new THREE.PerspectiveCamera(46, aspect, 0.1, 1000)
    this.battleCamera.name = 'BattleCamera'

    // Menu Camera (static character-screen showcase camera)
    this.menuCamera = new THREE.PerspectiveCamera(50, aspect, 0.1, 1000)
    this.menuCamera.name = 'MenuCamera'

    // Set initial camera
    this.currentCamera = this.getCameraForMode(this.currentMode)

    console.log('📷 Cameras initialized: ThirdPerson + Dialogue + Battle + FreeView(debug)')
    console.log(`📷 Current mode: ${this.currentMode}`)
  }

  private getCameraForMode(mode: InternalCameraMode): THREE.PerspectiveCamera {
    switch (mode) {
      case 'thirdperson': return this.thirdPersonCamera
      case 'dialogue': return this.dialogueCamera
      case 'battle': return this.battleCamera
      case 'menu': return this.menuCamera
      case 'freeview': return this.freeViewCamera
    }
  }

  private initializeControls(): void {
    // Orbit controls for debug freeview camera
    this.orbitControls = new OrbitControls(this.freeViewCamera, this.renderer.domElement)
    this.orbitControls.enableDamping = true
    this.orbitControls.dampingFactor = 0.05
    this.orbitControls.minDistance = 2
    this.orbitControls.maxDistance = 1000
    this.orbitControls.maxPolarAngle = Math.PI * 0.95
    this.orbitControls.minPolarAngle = Math.PI * 0.05
    this.orbitControls.target.set(0, this.config.freeViewCamera.targetHeight, 0)
    this.orbitControls.enabled = false  // Disabled by default — debug only
    this.orbitControls.update()
  }

  private setupEventListeners(): void {
    const isTouchDevice = 'ontouchstart' in window

    // Mouse movement for third-person camera orbit
    this.container.addEventListener('mousemove', this.onMouseMove.bind(this))

    // Reset manual mouse tracking on every new pointer interaction so that
    // the first subsequent mousemove recalibrates instead of computing a
    // stale delta (fixes touch-screen camera rotation bug).
    this.container.addEventListener('pointerdown', () => {
      this.lastMouseX = null
      this.lastMouseY = null
    })

    // Mouse look (desktop): the mouse turns the camera from the start; the pointer
    // is captured when the browser allows it. Esc releases the pointer and turns
    // mouse look off; any left click on the game (main.ts onCanvasMouseDown →
    // requestMouseLook) turns it back on.
    if (!isTouchDevice) {
      document.addEventListener('pointerlockchange', this.onPointerLockChange.bind(this))
      if (this.currentMode === 'thirdperson') {
        setTimeout(() => {
          if (this.currentMode === 'thirdperson' && document.pointerLockElement !== this.container) {
            this.container.requestPointerLock()?.catch?.(() => {})
          }
        }, 100)
      }
    }

    window.addEventListener('resize', this.handleResize.bind(this))
  }

  private initializePlayerSpotlight(): void {
    if (!this.config.spotlight.enabled) {
      console.log('💡 Player spotlight disabled via config')
      return
    }

    this.playerSpotlight = new THREE.SpotLight(0xffe9c4, this.config.spotlight.intensity)
    this.playerSpotlight.position.set(0, 40, -20)
    this.playerSpotlight.angle = this.config.spotlight.angle
    this.playerSpotlight.penumbra = this.config.spotlight.penumbra
    this.playerSpotlight.decay = this.config.spotlight.decay
    this.playerSpotlight.distance = this.config.spotlight.distance

    this.playerSpotlight.castShadow = true
    this.playerSpotlight.shadow.mapSize.width = 2048
    this.playerSpotlight.shadow.mapSize.height = 2048
    this.playerSpotlight.shadow.camera.near = 12.3
    this.playerSpotlight.shadow.camera.far = 93

    this.scene.add(this.playerSpotlight)
    this.scene.add(this.playerSpotlight.target)
    this.playerSpotlight.visible = true

    const angleDegrees = (this.config.spotlight.angle * 180 / Math.PI).toFixed(1)
    console.log(`💡 Player spotlight initialized - Intensity: ${this.config.spotlight.intensity}, Angle: ${angleDegrees}°, Distance: ${this.config.spotlight.distance}`)
  }

  // ============================================================================
  // CAMERA SWITCHING
  // ============================================================================

  public switchCamera(mode: CameraMode | 'freeview', immediate: boolean = false): void {
    if (this.currentMode === mode || this.isTransitioning) return

    const fromCamera = this.currentCamera
    const toCamera = this.getCameraForMode(mode as InternalCameraMode)

    if (immediate) {
      this.setActiveCamera(mode as InternalCameraMode, true)
    } else {
      this.startCameraTransition(fromCamera, toCamera, mode as InternalCameraMode)
    }
  }

  private startCameraTransition(
    from: THREE.Camera,
    to: THREE.Camera,
    targetMode: InternalCameraMode,
  ): void {
    this.isTransitioning = true
    this.transitionStart = performance.now()

    this.transitionFromPosition.copy(from.position)
    this.transitionFromRotation.copy(from.rotation)
    this.transitionToPosition.copy(to.position)
    this.transitionToRotation.copy(to.rotation)

    this.currentMode = targetMode
  }

  private setActiveCamera(mode: InternalCameraMode, requestPointerLock: boolean = false): void {
    this.currentMode = mode
    if (mode !== 'dialogue' && mode !== 'battle' && mode !== 'menu') {
      this.gameplayMode = mode
    }
    this.currentCamera = this.getCameraForMode(mode)
    if (mode === 'thirdperson') this.rigs.snap() // back from dialogue / battle / menu: cut, don't blend

    // Enable/disable controls
    this.orbitControls.enabled = (mode === 'freeview')

    // Handle pointer lock (desktop only)
    if (mode === 'thirdperson' && requestPointerLock && !('ontouchstart' in window)) {
      if (document.pointerLockElement !== this.container) {
        this.container.requestPointerLock().catch(() => {})
      }
    } else if (mode === 'freeview') {
      if (document.pointerLockElement === this.container) {
        document.exitPointerLock()
      }
    }

    this.applyPlayerMeshVisibility(mode)
    if (mode !== 'dialogue' && mode !== 'battle') {
      // Characters hidden for a dialogue / battle shot come back with gameplay
      this.occlusion.clearHidden()
      this.forceClearFadeOverlay(`setActiveCamera:${mode}`)
    }
    console.log(`📷 Active camera set: mode=${mode}, camera=${this.currentCamera.name}, gameplayMode=${this.gameplayMode}, pointerLock=${requestPointerLock}`)
  }

  private getResumeMode(): InternalCameraMode {
    if (this.priorMode === 'dialogue' || this.priorMode === 'battle') {
      return this.gameplayMode
    }
    return this.priorMode
  }

  private shouldPlayerMeshBeVisible(mode: InternalCameraMode = this.currentMode): boolean {
    return mode !== 'dialogue' && this.playerMeshHiddenReasons.size === 0
  }

  private applyPlayerMeshVisibility(mode: InternalCameraMode = this.currentMode): void {
    if (!this.playerMesh) return
    this.playerMesh.visible = this.shouldPlayerMeshBeVisible(mode)
  }

  public setPlayerMeshRenderSuppressed(reason: string, suppressed: boolean): void {
    if (suppressed) {
      this.playerMeshHiddenReasons.add(reason)
    } else {
      this.playerMeshHiddenReasons.delete(reason)
    }
    this.applyPlayerMeshVisibility()
  }

  // ============================================================================
  // MOUSE INPUT
  // ============================================================================

  private onMouseMove(event: MouseEvent): void {
    if (this.currentMode === 'thirdperson') {
      this.onMouseMoveThirdPerson(event)
    }
    // Other modes don't use mouse-driven camera rotation
  }

  private onPointerLockChange(): void {
    // Forget the last manual position so a later unlock/relock starts clean
    this.lastMouseX = null
    this.lastMouseY = null
    // Losing the lock (Esc) turns mouse look off until the next click
    if (document.pointerLockElement !== this.container) this.mouseLookEnabled = false
  }

  /** True while mouse movement turns the camera (desktop). */
  public isMouseLook(): boolean {
    return this.mouseLookEnabled
  }

  /** Turn mouse look on and capture the pointer (third-person only; needs a user gesture). */
  public requestMouseLook(): void {
    if ('ontouchstart' in window) return
    if (this.currentMode !== 'thirdperson') return
    this.mouseLookEnabled = true
    if (document.pointerLockElement === this.container) return
    this.lastMouseX = null
    this.lastMouseY = null
    this.container.requestPointerLock()?.catch?.(() => {})
  }

  // ============================================================================
  // THIRD-PERSON CAMERA
  // ============================================================================

  private onMouseMoveThirdPerson(event: MouseEvent): void {
    // Skip mouse-driven rotation while touch is actively controlling the camera.
    // The touch path (PlayerController → updatePlayerCameraFromGamepad) handles
    // this instead; letting stale mousemove deltas through here would fight it.
    if (this.touchLookActive) return

    let movementX = 0
    let movementY = 0

    if (document.pointerLockElement === this.container) {
      movementX = event.movementX || 0
      movementY = event.movementY || 0
    } else if (!('ontouchstart' in window) && !this.mouseLookEnabled) {
      // Desktop after Esc: mouse look is off until the next click
      return
    } else {
      if (this.lastMouseX === null || this.lastMouseY === null) {
        this.lastMouseX = event.clientX
        this.lastMouseY = event.clientY
        return
      }
      movementX = event.clientX - this.lastMouseX
      movementY = event.clientY - this.lastMouseY
      this.lastMouseX = event.clientX
      this.lastMouseY = event.clientY

      // Discard obviously stale deltas (e.g. from a compatibility mousemove
      // that references a position from a previous, distant touch session).
      const MAX_SANE_DELTA = 60
      if (Math.abs(movementX) > MAX_SANE_DELTA || Math.abs(movementY) > MAX_SANE_DELTA) {
        return
      }
    }

    const sens = this.config.thirdPerson.sensitivity
    this.applyLook(-movementX * sens, movementY * sens)
  }

  /** Look input from any device: turns the field orbit, or nudges an indoor rig. */
  private applyLook(yaw: number, pitch: number): void {
    if (this.rigs.active) {
      this.rigs.look(yaw, pitch)
      return
    }
    const { pitchMin, pitchMax } = this.config.thirdPerson
    this.tpYaw += yaw
    this.tpPitch = Math.max(pitchMin, Math.min(pitchMax, this.tpPitch + pitch))
  }

  /** Distance the level leaves free from a point along a direction (minus padding). */
  private clearDistance(from: THREE.Vector3, dir: THREE.Vector3, max: number): number {
    if (!this.config.thirdPerson.collisionEnabled || this.collisionMeshes.length === 0) return max
    this.cameraRaycaster.set(from, dir)
    this.cameraRaycaster.near = 0
    this.cameraRaycaster.far = max
    const hit = this.cameraRaycaster.intersectObjects(this.collisionMeshes, true)[0]
    return hit ? Math.max(hit.distance - this.config.thirdPerson.collisionPadding, 0.5) : max
  }

  private updateThirdPersonCamera(deltaTime: number): void {
    const feet = this.rigFeet.copy(this.playerPosition)
    feet.y -= PLAYER_HALF_HEIGHT

    const leftAt = this.rigs.updateZone(feet)
    if (leftAt !== null) {
      // Outdoors again: the orbit takes over facing the way the rig was facing
      this.tpYaw = leftAt
    }
    let field: CameraPose | null = null
    if (this.rigs.active) {
      this.aimSweep = null
      this.tpInitialised = false // the orbit starts fresh once outdoors, however the player gets there
    } else {
      this.updateFieldOrbit(deltaTime)
      field = { pos: this.tpCurrentPos, look: this.tpCurrentLookAt, fov: this.config.thirdPerson.fov }
    }

    const pose = this.rigs.compose(feet, deltaTime, field)
    this.thirdPersonCamera.position.copy(pose.pos)
    this.thirdPersonCamera.lookAt(pose.look)
    if (Math.abs(this.thirdPersonCamera.fov - pose.fov) > 1e-3) {
      this.thirdPersonCamera.fov = pose.fov
      this.thirdPersonCamera.updateProjectionMatrix()
    }
    this.applyPlayerMeshVisibility('thirdperson')
  }

  /**
   * World direction that "forward" input means right now. `x`, `y` is the
   * movement input (right, up); see CameraRigSystem.getMoveForward.
   */
  public getMoveForward(out: THREE.Vector3, x: number, y: number): THREE.Vector3 {
    return this.rigs.getMoveForward(out, x, y, this.currentCamera, this.tpYaw)
  }

  /** Free field orbit (outdoors): writes tpCurrentPos / tpCurrentLookAt. */
  private updateFieldOrbit(deltaTime: number): void {
    const cfg = this.config.thirdPerson
    this.stepAimSweep(deltaTime)

    const desiredPos = new THREE.Vector3()
    desiredPos.x = Math.sin(this.tpYaw) * Math.cos(this.tpPitch) * cfg.distance
    desiredPos.y = Math.sin(this.tpPitch) * cfg.distance + cfg.height
    desiredPos.z = Math.cos(this.tpYaw) * Math.cos(this.tpPitch) * cfg.distance
    desiredPos.add(this.playerPosition)

    const desiredLookAt = this.playerPosition.clone()
    desiredLookAt.y += cfg.lookAtHeight

    if (cfg.collisionEnabled) {
      const groundY = this.playerPosition.y + cfg.collisionPadding
      if (desiredPos.y < groundY) {
        desiredPos.y = groundY
      }

      if (this.collisionMeshes.length > 0) {
        const origin = desiredLookAt.clone()
        const direction = new THREE.Vector3().subVectors(desiredPos, origin)
        const maxDist = direction.length()
        if (maxDist > 0.01) {
          direction.normalize()
          this.cameraRaycaster.set(origin, direction)
          this.cameraRaycaster.near = 0
          this.cameraRaycaster.far = maxDist

          const hits = this.cameraRaycaster.intersectObjects(this.collisionMeshes, true)
          if (hits.length > 0) {
            const safeDist = Math.max(hits[0].distance - cfg.collisionPadding, 0.5)
            desiredPos.copy(origin).addScaledVector(direction, safeDist)
          }
        }
      }
    }

    if (!this.tpInitialised) {
      this.tpCurrentPos.copy(desiredPos)
      this.tpCurrentLookAt.copy(desiredLookAt)
      this.tpInitialised = true
    } else {
      this.tpCurrentPos.lerp(desiredPos, cfg.smoothing)
      this.tpCurrentLookAt.lerp(desiredLookAt, cfg.rotationSmoothing)
    }
  }

  // ============================================================================
  // UPDATE METHODS
  // ============================================================================

  public update(deltaTime: number): void {
    if (this.isTransitioning) {
      this.updateCameraTransition()
    }

    this.updatePlayerSpotlight()

    if (this.currentMode === 'freeview') {
      if (!this.orbitCameraOffset) {
        this.orbitCameraOffset = new THREE.Vector3()
        this.orbitCameraOffset.copy(this.config.freeViewCamera.position)
        this.freeViewCamera.position.copy(this.playerPosition).add(this.orbitCameraOffset)
        this.previousPlayerPosition.copy(this.playerPosition)
      }

      const playerDelta = new THREE.Vector3().subVectors(
        this.playerPosition,
        this.previousPlayerPosition,
      )
      this.freeViewCamera.position.add(playerDelta)
      this.orbitControls.target.add(playerDelta)
      this.orbitControls.update()
      this.orbitCameraOffset.copy(this.freeViewCamera.position).sub(this.playerPosition)
      this.previousPlayerPosition.copy(this.playerPosition)
    } else if (this.currentMode === 'thirdperson') {
      this.updateThirdPersonCamera(deltaTime)
    } else if (this.currentMode === 'dialogue') {
      // Static — position set during enterDialogueMode; animated only while sweeping to another NPC
      if (this.dialogueSweep) this.updateDialogueSweep(deltaTime)
      else this.recheckDialogueShot(deltaTime)
    } else if (this.currentMode === 'battle') {
      // Battle camera controller drives the camera
      this.battleCameraController.update(deltaTime)
    } else if (this.currentMode === 'menu') {
      // Static — position locked in enterMenuMode
    }
  }

  private updateCameraTransition(): void {
    const elapsed = (performance.now() - this.transitionStart) / 1000
    const progress = Math.min(elapsed / this.transitionDuration, 1)
    const easedProgress = 1 - Math.pow(1 - progress, 3)

    this.currentCamera.position.lerpVectors(
      this.transitionFromPosition,
      this.transitionToPosition,
      easedProgress,
    )

    const fromQuaternion = new THREE.Quaternion().setFromEuler(this.transitionFromRotation)
    const toQuaternion = new THREE.Quaternion().setFromEuler(this.transitionToRotation)
    const currentQuaternion = new THREE.Quaternion().slerpQuaternions(
      fromQuaternion,
      toQuaternion,
      easedProgress,
    )
    this.currentCamera.setRotationFromQuaternion(currentQuaternion)

    if (progress >= 1) {
      this.isTransitioning = false
      this.setActiveCamera(this.currentMode, false)
    }
  }

  // ============================================================================
  // SPOTLIGHT
  // ============================================================================

  private updatePlayerSpotlight(): void {
    if (!this.playerSpotlight) return

    const effectiveIntensity = this.config.spotlight.intensity * this.spotlightNightFactor
    this.playerSpotlight.intensity = effectiveIntensity
    this.playerSpotlight.visible = effectiveIntensity > 0.01

    const spotlightHeight = this.config.spotlight.height
    const cameraOffset = this.config.spotlight.offset

    this.playerSpotlight.position.set(
      this.playerPosition.x,
      this.playerPosition.y + spotlightHeight,
      this.playerPosition.z - cameraOffset,
    )

    this.playerSpotlight.target.position.copy(this.playerPosition)
    this.playerSpotlight.target.position.y += 0.5
    this.playerSpotlight.target.updateMatrixWorld()

    if (this.landSystem) {
      this.landSystem.setSpotlightPosition(this.playerSpotlight.position)
      const direction = new THREE.Vector3()
      direction
        .subVectors(this.playerSpotlight.target.position, this.playerSpotlight.position)
        .normalize()
      this.landSystem.setSpotlightDirection(direction)
      this.landSystem.setSpotlightColor(this.playerSpotlight.color)
      this.landSystem.setSpotlightIntensity(effectiveIntensity)
      this.landSystem.setSpotlightAngle?.(this.playerSpotlight.angle)
      this.landSystem.setSpotlightPenumbra?.(this.playerSpotlight.penumbra)
      this.landSystem.setSpotlightDistance?.(this.playerSpotlight.distance)
    }
  }

  public setPlayerSpotlightNightFactor(factor: number): void {
    this.spotlightNightFactor = THREE.MathUtils.clamp(factor, 0, 1)
  }

  // ============================================================================
  // PLAYER POSITION MANAGEMENT
  // ============================================================================

  public setPlayerPosition(position: THREE.Vector3): void {
    this.playerPosition.copy(position)
  }

  /**
   * Signal whether touch-based camera look is active.
   * When active, onMouseMoveThirdPerson is suppressed to prevent stale
   * compatibility-mouse-event deltas from fighting the touch camera path.
   */
  public setTouchLookActive(active: boolean): void {
    this.touchLookActive = active
    if (active) {
      this.lastMouseX = null
      this.lastMouseY = null
    }
  }

  public getPlayerPosition(): THREE.Vector3 {
    return this.playerPosition.clone()
  }

  public setPlayerHeight(height: number): void {
    this.playerHeight = height
  }

  // ============================================================================
  // GETTERS
  // ============================================================================

  public getCamera(): THREE.Camera {
    return this.currentCamera
  }

  public setModalRecoveryCallback(callback: ((reason: string) => void) | null): void {
    this.modalRecoveryCallback = callback
  }

  public getCurrentMode(): CameraMode | 'freeview' {
    return this.currentMode
  }

  public refreshViewport(width: number, height: number): void {
    const safeWidth = Math.max(width, 1)
    const safeHeight = Math.max(height, 1)
    const aspect = safeWidth / safeHeight

    this.freeViewCamera.aspect = aspect
    this.freeViewCamera.updateProjectionMatrix()

    this.thirdPersonCamera.aspect = aspect
    this.thirdPersonCamera.updateProjectionMatrix()

    this.dialogueCamera.aspect = aspect
    this.dialogueCamera.updateProjectionMatrix()

    this.battleCamera.aspect = aspect
    this.battleCamera.updateProjectionMatrix()
  }

  public registerPlayerMesh(mesh: THREE.Object3D): void {
    this.playerMesh = mesh
    this.applyPlayerMeshVisibility()
  }

  /** Debug-only: get the freeview camera for zoom-to-selection etc. */
  public getFreeViewCamera(): THREE.PerspectiveCamera {
    return this.freeViewCamera
  }

  public getThirdPersonCamera(): THREE.PerspectiveCamera {
    return this.thirdPersonCamera
  }

  public getThirdPersonYaw(): number {
    return this.rigs.active ? this.rigs.azimuth : this.tpYaw
  }

  /** Place the third-person camera at this orbit yaw (0 = behind a player facing −z). */
  public setThirdPersonYaw(yaw: number): void {
    this.tpYaw = yaw
  }

  public getThirdPersonPitch(): number {
    return this.tpPitch
  }

  /**
   * Sweep the third-person orbit so the camera looks past the player at `target`
   * (field-ability lock). Mouse / stick / touch look during the sweep cancels it.
   */
  public aimAt(target: THREE.Vector3, duration = 0.35): void {
    if (this.rigs.active) return // indoors the view stays directed
    const dx = target.x - this.playerPosition.x
    const dz = target.z - this.playerPosition.z
    if (dx * dx + dz * dz < 1e-4) return
    // Camera sits at player + (sin yaw, ·, cos yaw)·d, so behind = opposite the target
    let toYaw = Math.atan2(-dx, -dz)
    // shortest way round
    while (toYaw - this.tpYaw > Math.PI) toYaw -= Math.PI * 2
    while (toYaw - this.tpYaw < -Math.PI) toYaw += Math.PI * 2
    const cfg = this.config.thirdPerson
    // Low targets: look slightly down at them; keep the player's own pitch otherwise
    const toPitch = Math.max(cfg.pitchMin, Math.min(cfg.pitchMax, Math.max(this.tpPitch, 0.22)))
    this.aimSweep = {
      fromYaw: this.tpYaw, toYaw, fromPitch: this.tpPitch, toPitch,
      t: 0, dur: Math.max(0.05, duration), lastYaw: this.tpYaw, lastPitch: this.tpPitch,
    }
  }

  public isAimSweeping(): boolean {
    return this.aimSweep !== null || this.rigs.recentering
  }

  public cancelAim(): void {
    this.aimSweep = null
  }

  private stepAimSweep(dt: number): void {
    const s = this.aimSweep
    if (!s) return
    // Look input moved the orbit since our last write: the player takes over
    if (Math.abs(this.tpYaw - s.lastYaw) > 1e-4 || Math.abs(this.tpPitch - s.lastPitch) > 1e-4) {
      this.aimSweep = null
      return
    }
    s.t = Math.min(1, s.t + dt / s.dur)
    const k = s.t * s.t * (3 - 2 * s.t)
    this.tpYaw = s.fromYaw + (s.toYaw - s.fromYaw) * k
    this.tpPitch = s.fromPitch + (s.toPitch - s.fromPitch) * k
    s.lastYaw = this.tpYaw
    s.lastPitch = this.tpPitch
    if (s.t >= 1) this.aimSweep = null
  }

  /** Debug-only: get orbit controls for freeview. */
  public getOrbitControls(): OrbitControls {
    return this.orbitControls
  }

  public getPlayerSpotlight(): THREE.SpotLight | null {
    return this.playerSpotlight
  }

  /** Get the battle camera controller for choreography. */
  public getBattleCameraController(): BattleCameraController {
    return this.battleCameraController
  }

  /**
   * Update camera rotation from the right stick. Call EVERY frame on the
   * gamepad path (also with a zero stick) so the eased velocity can settle.
   *
   * stick (already radially deadzoned) → response curve (GAMEPAD_LOOK.curve)
   * → target angular velocity (yaw / pitch max rates, hold-to-boost)
   * → exponential easing (GAMEPAD_LOOK.smoothing, frame-rate independent).
   */
  public updatePlayerCameraFromGamepad(
    stickX: number,
    stickY: number,
    deltaTime: number,
  ): void {
    const cfg = GAMEPAD_LOOK
    const dt = Math.min(0.1, Math.max(0, deltaTime))
    if (dt === 0) return

    const mag = Math.min(1, Math.hypot(stickX, stickY))
    const shaped = mag > 0 ? Math.pow(mag, cfg.curve) / mag : 0 // scale applied to (x, y)

    // Hold near full tilt → ramp up to the boost (fast 180° turns stay possible).
    this.gpFullTiltTime = mag > 0.92 ? this.gpFullTiltTime + dt : 0
    const ramp = Math.min(1, Math.max(0, (this.gpFullTiltTime - cfg.boostAfter) / 0.35))
    const boost = 1 + (cfg.boost - 1) * ramp

    const targetX = stickX * shaped * cfg.yawSpeed * boost
    const targetY = stickY * shaped * cfg.pitchSpeed * (cfg.invertY ? -1 : 1)
    const k = cfg.smoothing > 0 ? 1 - Math.exp(-dt / cfg.smoothing) : 1
    this.gpLookVel.x += (targetX - this.gpLookVel.x) * k
    this.gpLookVel.y += (targetY - this.gpLookVel.y) * k
    if (mag === 0 && this.gpLookVel.lengthSq() < 1e-5) { this.gpLookVel.set(0, 0); return }

    if (this.currentMode === 'freeview') {
      const offset = new THREE.Vector3()
      offset.copy(this.freeViewCamera.position).sub(this.orbitControls.target)
      const spherical = new THREE.Spherical()
      spherical.setFromVector3(offset)

      spherical.theta -= this.gpLookVel.x * dt
      spherical.phi -= this.gpLookVel.y * dt
      spherical.phi = Math.max(
        this.orbitControls.minPolarAngle,
        Math.min(this.orbitControls.maxPolarAngle, spherical.phi),
      )

      offset.setFromSpherical(spherical)
      this.freeViewCamera.position.copy(this.orbitControls.target).add(offset)
      this.freeViewCamera.lookAt(this.orbitControls.target)

      if (this.orbitCameraOffset) {
        this.orbitCameraOffset.copy(offset)
      }
    } else if (this.currentMode === 'thirdperson') {
      const pitch = this.tpPitch + this.gpLookVel.y * dt
      this.applyLook(-this.gpLookVel.x * dt, this.gpLookVel.y * dt)
      // Don't keep pushing into the pitch limit (no sticky clamp on reversal).
      if (!this.rigs.active && this.tpPitch !== pitch) this.gpLookVel.y = 0
    } else {
      this.gpLookVel.set(0, 0)
    }
  }

  /**
   * Update camera rotation from touch input.
   * Unlike the gamepad path this does NOT multiply by deltaTime — touch deltas
   * are already per-frame accumulated pixel values, so time-scaling would make
   * sensitivity frame-rate dependent (too slow on high-refresh-rate phones).
   * Sensitivity: ~150° rotation for a full 375 px phone-width swipe.
   */
  public updatePlayerCameraFromTouch(rawDeltaX: number, rawDeltaY: number): void {
    const touchSens = 0.007 // rad per raw CSS pixel
    if (this.currentMode === 'thirdperson') {
      this.applyLook(-rawDeltaX * touchSens, rawDeltaY * touchSens)
    } else if (this.currentMode === 'freeview') {
      const orbitSens = 0.005
      const offset = new THREE.Vector3()
      offset.copy(this.freeViewCamera.position).sub(this.orbitControls.target)
      const spherical = new THREE.Spherical()
      spherical.setFromVector3(offset)
      spherical.theta -= rawDeltaX * orbitSens
      spherical.phi -= rawDeltaY * orbitSens
      spherical.phi = Math.max(
        this.orbitControls.minPolarAngle,
        Math.min(this.orbitControls.maxPolarAngle, spherical.phi),
      )
      offset.setFromSpherical(spherical)
      this.freeViewCamera.position.copy(this.orbitControls.target).add(offset)
      this.freeViewCamera.lookAt(this.orbitControls.target)
      if (this.orbitCameraOffset) {
        this.orbitCameraOffset.copy(offset)
      }
    }
  }

  public setTransitionDuration(duration: number): void {
    this.transitionDuration = duration
  }

  // ============================================================================
  // UTILITY
  // ============================================================================

  private handleResize = (): void => {
    const width = Math.max(window.innerWidth, 1)
    const height = Math.max(window.innerHeight, 1)
    const aspect = width / height

    this.freeViewCamera.aspect = aspect
    this.freeViewCamera.updateProjectionMatrix()

    this.thirdPersonCamera.aspect = aspect
    this.thirdPersonCamera.updateProjectionMatrix()

    this.dialogueCamera.aspect = aspect
    this.dialogueCamera.updateProjectionMatrix()

    this.battleCamera.aspect = aspect
    this.battleCamera.updateProjectionMatrix()
  }

  public getCameraInfo(): object {
    return {
      currentMode: this.currentMode,
      isTransitioning: this.isTransitioning,
      freeViewCamera: {
        position: this.freeViewCamera.position.toArray(),
        rotation: this.freeViewCamera.rotation.toArray(),
      },
      thirdPersonCamera: {
        position: this.thirdPersonCamera.position.toArray(),
        rotation: this.thirdPersonCamera.rotation.toArray(),
        yaw: this.tpYaw,
        pitch: this.tpPitch,
      },
      battleCameraActive: this.battleCameraController.active,
    }
  }

  public setCollisionMeshes(meshes: THREE.Object3D[]): void {
    this.collisionMeshes = meshes
    console.log(`📷 Camera collision meshes updated (${meshes.length} root objects)`)
  }

  public addCollisionMeshes(meshes: THREE.Object3D[]): void {
    this.collisionMeshes.push(...meshes)
    console.log(`📷 Camera collision meshes appended (+${meshes.length}, total ${this.collisionMeshes.length})`)
  }

  public setLandSystem(landSystem: any): void {
    this.landSystem = landSystem
    console.log('📷 Land system linked to CameraManager for spotlight updates')
  }

  // ============================================================================
  // DEBUG FREEVIEW
  // ============================================================================

  /** Enable debug freeview (orbital camera). */
  public enableDebugFreeview(): void {
    this.switchCamera('freeview', true)
  }

  /** Disable debug freeview — return to thirdperson. */
  public disableDebugFreeview(): void {
    if (this.currentMode === 'freeview') {
      this.switchCamera('thirdperson', true)
    }
  }

  // ============================================================================
  // DIALOGUE CAMERA
  // ============================================================================

  public enterDialogueMode(npcPosition: THREE.Vector3, npcRotation: number, npcId?: string, opts: { showPlayer?: boolean } = {}): void {
    this.dialogueShowPlayer = opts.showPlayer ?? false
    this.priorMode =
      this.currentMode === 'dialogue' || this.currentMode === 'battle'
        ? this.gameplayMode
        : this.currentMode
    console.log(`📷 Dialogue enter requested: current=${this.currentMode}, prior=${this.priorMode}, gameplay=${this.gameplayMode}`)

    const npcForward = new THREE.Vector3(Math.sin(npcRotation), 0, Math.cos(npcRotation))
    const { bodyCenter, frontDist, fov } = this.dialogueCameraParams

    this.dialogueTargetPos
      .copy(npcPosition)
      .addScaledVector(npcForward, frontDist)
    this.dialogueTargetPos.y = npcPosition.y + bodyCenter

    this.dialogueTargetLookAt.copy(npcPosition)
    this.dialogueTargetLookAt.y += bodyCenter
    const npcFeet = npcPosition.clone()

    this.fadeTransition(
      0.3,
      () => {
        this.setPlayerMeshRenderSuppressed('dialogue', !this.dialogueShowPlayer)
        // Solve at the cut (actors may have moved during the fade-out)
        const solved = this.solveDialogueShot(npcFeet, npcId, fov)
        this.dialogueCamera.fov = solved.fov
        this.dialogueCamera.updateProjectionMatrix()
        this.dialogueCamera.position.copy(this.dialogueTargetPos)
        this.dialogueCamera.lookAt(this.dialogueTargetLookAt)
        this.dialogueLookAtCurrent.copy(this.dialogueTargetLookAt)
        this.dialogueSweep = null
        this.switchCamera('dialogue', true)
        console.log(`📷 Dialogue camera activated: prior=${this.priorMode}, current=${this.currentMode}`)
      },
      'enter-dialogue',
      '#000',
    )
  }

  public exitDialogueMode(): void {
    // Allow exit if currently in dialogue OR if a dialogue-enter fade is still
    // in progress (user confirmed very fast before the fade mid-point fired).
    // The exit fade will be queued and run after the enter fade completes.
    if (this.currentMode !== 'dialogue' && !this.isFading()) return
    const resumeMode = this.getResumeMode()
    console.log(`📷 Dialogue exit requested: current=${this.currentMode}, prior=${this.priorMode}, resume=${resumeMode}`)
    this.fadeTransition(
      0.3,
      () => {
        this.setPlayerMeshRenderSuppressed('dialogue', false)
        this.dialogueShowPlayer = false
        this.occlusion.clearHidden()
        this.dialogueSubjects = []
        this.lastDialogueSolution = null
        this.switchCamera(resumeMode as CameraMode, true)
        this.requestModalRecovery('exit-dialogue')
        console.log(`📷 Dialogue camera exited: resumed=${resumeMode}, current=${this.currentMode}`)
      },
      'exit-dialogue',
      '#000',
    )
  }

  /**
   * Smoothly update the dialogue camera target to face a different NPC
   * without triggering a full fade transition. Used when cycling through
   * a cluster of NPCs during dialogue.
   */
  public updateDialogueTarget(npcPosition: THREE.Vector3, npcRotation: number, npcId?: string): void {
    if (this.currentMode !== 'dialogue') return

    const npcForward = new THREE.Vector3(Math.sin(npcRotation), 0, Math.cos(npcRotation))
    const { bodyCenter, frontDist, fov } = this.dialogueCameraParams

    this.dialogueTargetPos
      .copy(npcPosition)
      .addScaledVector(npcForward, frontDist)
    this.dialogueTargetPos.y = npcPosition.y + bodyCenter

    this.dialogueTargetLookAt.copy(npcPosition)
    this.dialogueTargetLookAt.y += bodyCenter

    const solved = this.solveDialogueShot(npcPosition, npcId, fov)
    this.dialogueCamera.fov = solved.fov
    this.dialogueCamera.updateProjectionMatrix()
    // Sweep from the current framing to the new NPC so the change of speaker reads clearly.
    this.dialogueSweep = {
      fromPos: this.dialogueCamera.position.clone(),
      fromLookAt: this.dialogueLookAtCurrent.clone(),
      elapsed: 0,
      duration: Math.max(0.01, this.dialogueSweepDuration),
    }
  }

  /** Advance the NPC-to-NPC dialogue sweep: eased, with a slight rise + pull-back mid-way. */
  private updateDialogueSweep(deltaTime: number): void {
    const sw = this.dialogueSweep
    if (!sw) return
    sw.elapsed += deltaTime
    const t = Math.min(1, sw.elapsed / sw.duration)
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
    const lift = Math.sin(t * Math.PI)
    const pos = new THREE.Vector3().lerpVectors(sw.fromPos, this.dialogueTargetPos, e)
    this.dialogueLookAtCurrent.lerpVectors(sw.fromLookAt, this.dialogueTargetLookAt, e)
    // Pull back from the look target and rise a little at the middle of the sweep.
    const back = pos.clone().sub(this.dialogueLookAtCurrent)
    if (back.lengthSq() > 1e-6) pos.addScaledVector(back.normalize(), lift * 0.6)
    pos.y += lift * 0.25
    // Keep the sweep path out of walls; hide anyone it passes behind
    if (this.occlusion.enabled) {
      this.occlusion.clampToLevel(this.dialogueLookAtCurrent, pos)
      const subjects = [this.dialogueLookAtCurrent]
      const blockers = this.occlusion.actorBlockers(pos, subjects, this.dialogueExclude)
      if (blockers.length) this.occlusion.addHidden(blockers)
    }
    this.dialogueCamera.position.copy(pos)
    this.dialogueCamera.lookAt(this.dialogueLookAtCurrent)
    if (t >= 1) this.dialogueSweep = null
  }

  /**
   * Run the dialogue framing (already in dialogueTargetPos / LookAt) through
   * the occlusion solver; updates the targets and the hidden set in place.
   */
  private solveDialogueShot(npcFeet: THREE.Vector3, npcId: string | undefined, fov: number): { fov: number } {
    const { bodyCenter } = this.dialogueCameraParams
    const chest = this.dialogueTargetLookAt.clone()
    const head = new THREE.Vector3(npcFeet.x, npcFeet.y + Math.max(bodyCenter + 0.6, 1.5), npcFeet.z)
    this.dialogueSubjects = [chest, head]
    // The speaker is the subject. The player is hidden in regular dialogue (never
    // a blocker then); in a party skit the player is visible and can block.
    this.dialogueExclude = this.dialogueShowPlayer
      ? [npcId ?? 'player']
      : (npcId ? [npcId, 'player'] : ['player'])
    const solution = this.occlusion.solve({
      pose: { pos: this.dialogueTargetPos.clone(), lookAt: this.dialogueTargetLookAt.clone(), fov },
      subjects: this.dialogueSubjects,
      pivot: chest,
      exclude: this.dialogueExclude,
    })
    this.lastDialogueSolution = solution
    this.dialogueTargetPos.copy(solution.pose.pos)
    this.dialogueTargetLookAt.copy(solution.pose.lookAt)
    this.occlusion.setHidden(solution.hide)
    this.dialogueRecheckTimer = 0
    if (solution.status !== 'clear') console.log(`📷 Dialogue shot ${solution.status}: ${solution.reason}`)
    return { fov: solution.pose.fov }
  }

  /** While a dialogue shot holds, hide any character that steps into the line of sight. */
  private recheckDialogueShot(dt: number): void {
    if (!this.occlusion.enabled || this.dialogueSubjects.length === 0) return
    this.dialogueRecheckTimer -= dt
    if (this.dialogueRecheckTimer > 0) return
    this.dialogueRecheckTimer = 0.25
    const blockers = this.occlusion.actorBlockers(this.dialogueCamera.position, this.dialogueSubjects, this.dialogueExclude)
    if (blockers.length) this.occlusion.addHidden(blockers)
  }

  // ============================================================================
  // SHOT OCCLUSION (dialogue + battle)
  // ============================================================================

  /** Characters that can block (or be hidden from) dialogue and battle shots. */
  public setOcclusionActorProvider(provider: () => OcclusionActor[]): void {
    this.occlusion.setActorProvider(provider)
  }

  public get occlusionEnabled(): boolean {
    return this.occlusion.enabled
  }

  public set occlusionEnabled(on: boolean) {
    this.occlusion.enabled = on
    if (!on) this.occlusion.clearHidden()
    console.log(`📷 Shot occlusion ${on ? 'ON' : 'OFF'} (applies from the next cut)`)
  }

  /** Show any character hidden for the current shot (e.g. before a full-scene showcase). */
  public clearShotHides(): void {
    this.occlusion.clearHidden()
  }

  /** Status of the current dialogue shot, or of every battle shot for the current positions. */
  public getShotReport(): { mode: string; rows: Array<Record<string, string>>; hidden: string[] } {
    const hidden = this.occlusion.getHiddenIds()
    if (this.currentMode === 'battle') {
      return { mode: 'battle', rows: this.battleCameraController.reportShots(), hidden }
    }
    if (this.currentMode === 'dialogue') {
      const s = this.lastDialogueSolution
      return {
        mode: 'dialogue',
        rows: s ? [{ shot: 'dialogue', status: s.status, reason: s.reason, hide: s.hide.join(', ') }] : [],
        hidden,
      }
    }
    return { mode: this.currentMode, rows: [], hidden }
  }

  // ============================================================================
  // BATTLE CAMERA
  // ============================================================================

  /**
   * Enter battle camera mode.
   * White-flash transition → wideAction establishing shot → attackerFocus.
   * Positions should already be staged to 8 units apart by BattleSystem.
   */
  public enterBattleMode(playerPosition: THREE.Vector3, npcPosition: THREE.Vector3, focusIds?: string[]): void {
    this.priorMode =
      this.currentMode === 'dialogue' || this.currentMode === 'battle'
        ? this.gameplayMode
        : this.currentMode
    console.log(`📷 Battle enter requested: current=${this.currentMode}, prior=${this.priorMode}, gameplay=${this.gameplayMode}`)

    // Configure the battle camera controller with combatant positions
    this.battleCameraController.setBattlePositions(playerPosition, npcPosition, focusIds)

    this.flashTransition(0.25, () => {
      // Switch to battle camera
      this.setActiveCamera('battle', false)
      this.battleCameraController.start()

      // Establishing shot: wideAction hold → attackerFocus for the player's first turn.
      this.battleCameraController.playOpening(() => {
        console.log('📷 Battle opening beat complete — attackerFocus active')
      })

      console.log(
        `📷 Battle camera activated: prior=${this.priorMode}, current=${this.currentMode}, ` +
        `player=(${playerPosition.x.toFixed(2)}, ${playerPosition.y.toFixed(2)}, ${playerPosition.z.toFixed(2)}), ` +
        `enemy=(${npcPosition.x.toFixed(2)}, ${npcPosition.y.toFixed(2)}, ${npcPosition.z.toFixed(2)})`,
      )
    }, 'enter-battle')
  }

  // ============================================================================
  // MENU CAMERA
  // ============================================================================

  /**
   * Enter menu camera mode.
   * The camera is placed in front of the player (direction they face),
   * elevated slightly, looking back at the avatar's chest — classic RPG
   * character-screen framing.
   */
  public enterMenuMode(playerPosition: THREE.Vector3, playerYaw: number): void {
    this.priorMode =
      this.currentMode === 'menu'
        ? this.gameplayMode
        : this.currentMode

    const playerForward = new THREE.Vector3(Math.sin(playerYaw), 0, Math.cos(playerYaw))
    const camPos = playerPosition.clone()
      .addScaledVector(playerForward, 6.5)   // stepped back
      .add(new THREE.Vector3(0, 0.8, 0))     // lower — shows more of the body
    const lookAt = playerPosition.clone().add(new THREE.Vector3(0, 0.9, 0))

    this.menuCamera.position.copy(camPos)
    this.menuCamera.lookAt(lookAt)
    this.setActiveCamera('menu', false)
    console.log(`📷 Menu camera activated: prior=${this.priorMode}`)
  }

  /** Return from menu camera to the gameplay camera. */
  public exitMenuMode(): void {
    if (this.currentMode !== 'menu') return
    const resumeMode = this.getResumeMode()
    this.switchCamera(resumeMode as CameraMode, true)
    this.requestModalRecovery('exit-menu')
    console.log(`📷 Menu camera exited: resumed=${resumeMode}`)
  }

  /**
   * Return from a battle victory showcase directly to gameplay rather than
   * restoring the battle camera that preceded the menu-style framing.
   */
  public exitVictoryMode(): void {
    if (this.currentMode !== 'menu') return
    this.battleCameraController.stop()
    this.switchCamera('thirdperson', true)
    this.requestModalRecovery('exit-victory')
    console.log('📷 Victory camera exited: resumed=thirdperson')
  }

  /**
   * Exit battle camera mode — white flash back to thirdperson.
   */
  public exitBattleMode(): void {
    if (this.currentMode !== 'battle') return
    const resumeMode = this.getResumeMode()
    console.log(`📷 Battle exit requested: current=${this.currentMode}, prior=${this.priorMode}, resume=${resumeMode}`)

    this.flashTransition(0.25, () => {
      this.battleCameraController.stop()
      this.switchCamera(resumeMode as CameraMode, true)
      this.requestModalRecovery('exit-battle')
      console.log(`📷 Battle camera exited: resumed=${resumeMode}, current=${this.currentMode}`)
    }, 'exit-battle')
  }

  /**
   * Request a battle camera shot cut (for use by BattleSystem during turns).
   */
  public battleCutTo(shotType: BattleShotType): void {
    if (this.currentMode !== 'battle') return
    this.battleCameraController.cutTo(shotType)
  }

  /**
   * Queue a battle camera sequence (for use by BattleSystem during attacks).
   */
  public battlePlaySequence(shots: BattleCameraShot[]): void {
    if (this.currentMode !== 'battle') return
    this.battleCameraController.playSequence(shots)
  }

  /**
   * Update battle positions (e.g. after player teleports for attack).
   */
  public updateBattlePositions(player: THREE.Vector3, enemy: THREE.Vector3, focusIds?: string[]): void {
    this.battleCameraController.setBattlePositions(player, enemy, focusIds)
  }

  // ============================================================================
  // TRANSITIONS
  // ============================================================================

  /**
   * Fade to colour and back, calling onMidFade at the peak.
   * Used for dialogue (black fade) and can be used for other transitions.
   */
  private fadeTransition(
    halfDuration: number,
    onMidFade: () => void,
    label: string = 'modal-transition',
    colour: string = '#000',
  ): void {
    if (this.dialogueFading) {
      this.pendingFadeRequest = { halfDuration, onMidFade, label }
      console.log(`📷 Fade queued: label=${label}, current=${this.currentMode}, prior=${this.priorMode}, gameplay=${this.gameplayMode}`)
      return
    }
    this.dialogueFading = true
    console.log(`📷 Fade start: label=${label}, current=${this.currentMode}, prior=${this.priorMode}, gameplay=${this.gameplayMode}`)

    if (!this.dialogueFadeOverlay) {
      this.dialogueFadeOverlay = document.createElement('div')
      this.dialogueFadeOverlay.style.cssText =
        'position:fixed;inset:0;opacity:0;pointer-events:none;z-index:9998;transition-property:opacity;'
      document.body.appendChild(this.dialogueFadeOverlay)
    }
    const el = this.dialogueFadeOverlay
    el.style.background = colour
    el.style.display = 'block'
    el.style.visibility = 'visible'
    el.style.transitionDuration = `${halfDuration}s`
    el.style.opacity = '0'
    void el.offsetWidth
    el.style.opacity = '1'

    const safetyMs = (halfDuration * 2 + 0.5) * 1000
    const safetyTimer = setTimeout(() => {
      if (this.dialogueFading) {
        this.forceClearFadeOverlay(`safety-timeout:${label}`)
      }
    }, safetyMs)

    setTimeout(() => {
      onMidFade()
      el.style.opacity = '0'
      setTimeout(() => {
        clearTimeout(safetyTimer)
        this.dialogueFading = false
        el.style.display = 'none'
        el.style.visibility = 'hidden'
        console.log(`📷 Fade end: label=${label}, current=${this.currentMode}, prior=${this.priorMode}, gameplay=${this.gameplayMode}`)
        const pending = this.pendingFadeRequest
        this.pendingFadeRequest = null
        if (pending) {
          this.fadeTransition(pending.halfDuration, pending.onMidFade, pending.label)
        }
      }, halfDuration * 1000)
    }, halfDuration * 1000)
  }

  /**
   * White flash transition — fast flash to white and back.
   * Used for battle enter/exit.
   */
  private flashTransition(
    halfDuration: number,
    onMidFlash: () => void,
    label: string = 'flash-transition',
  ): void {
    this.fadeTransition(halfDuration, onMidFlash, label, '#fff')
  }

  public isInDialogueMode(): boolean {
    return this.currentMode === 'dialogue'
  }

  /** True when no level collision geometry lies between the two points (battle staging probes). */
  public isLevelLineClear(from: THREE.Vector3, to: THREE.Vector3): boolean {
    return this.occlusion.isLevelClear(to, [from])
  }

  public isInBattleMode(): boolean {
    return this.currentMode === 'battle'
  }

  public isFading(): boolean {
    return this.dialogueFading || this.pendingFadeRequest !== null
  }

  private forceClearFadeOverlay(reason: string): void {
    if (!this.dialogueFadeOverlay) return
    this.dialogueFadeOverlay.style.transitionDuration = '0s'
    this.dialogueFadeOverlay.style.opacity = '0'
    this.dialogueFadeOverlay.style.display = 'none'
    this.dialogueFadeOverlay.style.visibility = 'hidden'
    this.dialogueFading = false
    this.pendingFadeRequest = null
    console.log(`📷 Fade overlay force-cleared: reason=${reason}, current=${this.currentMode}, gameplay=${this.gameplayMode}`)
  }

  private requestModalRecovery(reason: string): void {
    if (!this.modalRecoveryCallback) return
    requestAnimationFrame(() => {
      this.modalRecoveryCallback?.(`${reason}:raf`)
      setTimeout(() => {
        this.modalRecoveryCallback?.(`${reason}:timeout`)
      }, 150)
    })
  }

  // ============================================================================
  // DISPOSE
  // ============================================================================

  public dispose(): void {
    this.orbitControls.dispose()
    this.container.removeEventListener('mousemove', this.onMouseMove.bind(this))
    document.removeEventListener('pointerlockchange', this.onPointerLockChange.bind(this))
    window.removeEventListener('resize', this.handleResize.bind(this))
  }
}
