import * as THREE from 'three'
import type { CameraOcclusion, ShotSolution } from './CameraOcclusion'

// ============================================================================
// BATTLE CAMERA CONTROLLER
// Cut-based cinematic camera system for turn-based battle sequences.
//
// Design philosophy: punchy, efficient hard cuts between fixed positions —
// manga-panel rhythm. Every battle opens on a static wideAction establishing
// shot (same SHOT_PARAMS system as every other cut — no hidden hardcoded framing).
// Each cut answers: whose action matters most right now, and what angle
// makes it hit hardest?
// ============================================================================

export type BattleShotType =
  // Base / menu state
  | 'menuIdle'          // ¾ isometric overview — full battlefield readable
  // Player action shots
  | 'attackerFocus'     // Medium low-angle on the player — physicality emphasis
  | 'strikeImpact'      // Tight shot at the point of melee impact
  | 'targetReaction'    // Cut to enemy receiving hit — recoil / damage flash
  // Enemy action shots
  | 'enemyFocus'        // Low-angle dramatic framing on the enemy attacker
  | 'playerReaction'    // Cut to player receiving hit
  // Special event shots
  | 'deathHold'         // Wider deliberate frame on a dying unit
  | 'victoryPose'       // Heroic framing on the player's post-battle victory pose
  | 'wideAction'        // Broad frame for magic / area-of-effect skills
  | 'overShoulder'      // Utility: behind player looking at enemy
  // Legacy aliases (kept for external compatibility)
  | 'establishing'
  | 'playerCloseUp'
  | 'enemyCloseUp'

export interface BattleCameraShot {
  type: BattleShotType
  duration: number            // seconds this shot holds before advancing
  fov?: number                // override FOV for this shot
  /** When true the camera hard-cuts to position instantly (default). */
  hardCut?: boolean
  onStart?: () => void        // fires when shot begins
  onComplete?: () => void     // fires when shot ends
}

export interface BattlePositions {
  player: THREE.Vector3
  enemy: THREE.Vector3
}

/** Easing: ease-out cubic */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

// ============================================================================
// PER-SHOT CAMERA PARAMETERS  (edit these to dial in angles)
// ============================================================================
//
// posAnchor / lookAnchor: the world-space reference point.
//   'player'  — player's battle position
//   'enemy'   — enemy's battle position
//   'mid'     — midpoint between the two
//   'impact'  — lerp(player, enemy, 0.75): the melee contact zone
//
// Offsets are in world units, relative to the anchor, along the
// battlefield-local axes:
//   fwdOffset    — along the player→enemy direction (positive = toward enemy)
//   sideOffset   — perpendicular (positive = camera's right in menu-idle view)
//   heightOffset — above the anchor's Y
//
// lookFwdOffset / lookSideOffset fine-shift the look-at point along those
// same axes (leave 0 in the common case).
//
export interface ShotParams {
  posAnchor: 'player' | 'enemy' | 'mid' | 'impact'
  fwdOffset: number
  sideOffset: number
  heightOffset: number
  lookAnchor: 'player' | 'enemy' | 'mid' | 'impact'
  lookFwdOffset: number
  lookSideOffset: number
  lookHeightOffset: number
  fov: number
}

export const SHOT_PARAMS: Record<BattleShotType, ShotParams> = {
  // ¾ isometric overview — wide enough to read both combatants + UI
  menuIdle:       { posAnchor: 'mid',    fwdOffset: -8.2, sideOffset: -10.3, heightOffset: 3.3, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.2,  fov: 30 },
  // Player action shots
  attackerFocus:  { posAnchor: 'player', fwdOffset:  -8, sideOffset:  -3.5, heightOffset: 0, lookAnchor: 'player', lookFwdOffset: -3.35, lookSideOffset: -2, lookHeightOffset: 0.4, fov: 20 },
  strikeImpact:   { posAnchor: 'impact', fwdOffset: -7.4, sideOffset: -5.7, heightOffset: 2.4, lookAnchor: 'impact', lookFwdOffset: -1.9, lookSideOffset: -1.75, lookHeightOffset: 1.4, fov: 20 },
  targetReaction: { posAnchor: 'enemy',  fwdOffset: -6.7, sideOffset:   0.0, heightOffset: 1.3, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
  // Enemy action shots
  enemyFocus:     { posAnchor: 'enemy',  fwdOffset:  -5.7, sideOffset:   0.1, heightOffset: 1.7, lookAnchor: 'enemy',  lookFwdOffset: 3.35, lookSideOffset: 0, lookHeightOffset: 0.15, fov: 41 },
  playerReaction: { posAnchor: 'player', fwdOffset:  8.3, sideOffset:  -4.1, heightOffset: 0.5, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.35, fov: 27 },
  // Special event shots
  deathHold:      { posAnchor: 'enemy',  fwdOffset:  5.9, sideOffset:   0.6, heightOffset: 2.3, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.7,  fov: 32 },
  victoryPose:    { posAnchor: 'player', fwdOffset: -4.5, sideOffset:   3.0, heightOffset: 1.4, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: -0.4, lookHeightOffset: 0.9, fov: 42 },
  wideAction:     { posAnchor: 'mid',    fwdOffset: -3.8, sideOffset:   7.7, heightOffset: 2.1, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.65, fov: 60 },
  overShoulder:   { posAnchor: 'player', fwdOffset: -1.5, sideOffset:   0.8, heightOffset: 1.0, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.4,  fov: 81 },
  // Legacy aliases — unchanged
  establishing:   { posAnchor: 'mid',    fwdOffset: -1.5, sideOffset:   8.0, heightOffset: 5.5, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.8,  fov: 48 },
  playerCloseUp:  { posAnchor: 'player', fwdOffset: -2.2, sideOffset:  -0.8, heightOffset: 1.3, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
  enemyCloseUp:   { posAnchor: 'enemy',  fwdOffset:  2.2, sideOffset:   0.8, heightOffset: 1.3, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
}

// Mobile-only defaults — tuned for handheld portrait/tablet framing (debug GUI →
// Battle Camera → Mobile Shot Params can still tweak these live). Desktop values above
// are untouched. Active only when mobile mode is on (see detectMobileDevice below).
export const SHOT_PARAMS_MOBILE: Record<BattleShotType, ShotParams> = {
  menuIdle:       { posAnchor: 'mid',    fwdOffset: -8.2, sideOffset: -10.3, heightOffset: 3.3, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.2,  fov: 30 },
  // Player action shots
  attackerFocus:  { posAnchor: 'player', fwdOffset: -12, sideOffset: -3.6, heightOffset: 0, lookAnchor: 'player', lookFwdOffset: 4, lookSideOffset: -0.7, lookHeightOffset: 0.8, fov: 20 },
  strikeImpact:   { posAnchor: 'impact', fwdOffset: -7.4, sideOffset: -5, heightOffset: 2.4, lookAnchor: 'impact', lookFwdOffset: -1.9, lookSideOffset: -1.75, lookHeightOffset: 1.95, fov: 40 },
  targetReaction: { posAnchor: 'enemy',  fwdOffset: -6.7, sideOffset:   0.0, heightOffset: 1.3, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
  // Enemy action shots
  enemyFocus:     { posAnchor: 'enemy',  fwdOffset:  -5.7, sideOffset:   0.1, heightOffset: 1.7, lookAnchor: 'enemy',  lookFwdOffset: 3.35, lookSideOffset: 0, lookHeightOffset: 0.15, fov: 41 },
  playerReaction: { posAnchor: 'player', fwdOffset: 1.1, sideOffset: -3.3, heightOffset: 0, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: 1.95, lookHeightOffset: 0, fov: 52 },
  // Special event shots
  deathHold:      { posAnchor: 'enemy',  fwdOffset:  8.5, sideOffset:   0.6, heightOffset: 2.0, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.9,  fov: 46 },
  victoryPose:    { posAnchor: 'player', fwdOffset: -7.0, sideOffset:   3.0, heightOffset: 1.2, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: -0.4, lookHeightOffset: 1.0, fov: 42 },
  wideAction:     { posAnchor: 'mid',    fwdOffset: -6.5, sideOffset: -0.8, heightOffset: 2.1, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0,    fov: 90 },
  overShoulder:   { posAnchor: 'player', fwdOffset: -2.5, sideOffset: -0.5, heightOffset: 1,   lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 4,    fov: 76 },
  // Legacy aliases — unchanged
  establishing:   { posAnchor: 'mid',    fwdOffset: -1.5, sideOffset:   8.0, heightOffset: 5.5, lookAnchor: 'mid',    lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 0.8,  fov: 48 },
  playerCloseUp:  { posAnchor: 'player', fwdOffset: -2.2, sideOffset:  -0.8, heightOffset: 1.3, lookAnchor: 'player', lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
  enemyCloseUp:   { posAnchor: 'enemy',  fwdOffset:  2.2, sideOffset:   0.8, heightOffset: 1.3, lookAnchor: 'enemy',  lookFwdOffset: 0, lookSideOffset: 0, lookHeightOffset: 1.0,  fov: 40 },
}

/**
 * Who each shot must keep in view (CameraOcclusion). 'player' is the party
 * anchor, 'enemy' the enemy anchor, 'both' frames the pair.
 */
export const SHOT_SUBJECTS: Record<BattleShotType, 'player' | 'enemy' | 'both'> = {
  menuIdle: 'both',
  attackerFocus: 'player',
  strikeImpact: 'both',
  targetReaction: 'enemy',
  enemyFocus: 'enemy',
  playerReaction: 'player',
  deathHold: 'enemy',
  victoryPose: 'player',
  wideAction: 'both',
  overShoulder: 'enemy',
  establishing: 'both',
  playerCloseUp: 'player',
  enemyCloseUp: 'enemy',
}

/** Seconds between checks for characters that walked into a held shot. */
const ACTOR_RECHECK_INTERVAL = 0.2

/** True on touch-primary (coarse pointer) devices — phones and tablets, not mouse/trackpad laptops. */
function hasCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(pointer: coarse)').matches
}

/** True when the viewport is taller than it is wide. */
function isPortraitViewport(): boolean {
  if (typeof window === 'undefined') return false
  return window.innerHeight > window.innerWidth
}

/**
 * Decide whether SHOT_PARAMS_MOBILE should drive the camera right now.
 * Handheld framing (mobile) is about aspect ratio, not device class:
 *  - Non-touch devices (mouse/trackpad laptops, monitors) always use desktop params.
 *  - Touch devices in portrait — phones AND tablets, any size — use mobile params,
 *    since a tall narrow viewport needs the same tighter framing regardless of screen size.
 *  - Touch devices in landscape use desktop params — a wide viewport reads like a
 *    laptop/monitor whether it's a tablet or a phone rotated sideways.
 * Re-evaluated live (not cached) so rotating the device mid-battle updates framing.
 */
function detectMobileDevice(): boolean {
  return hasCoarsePointer() && isPortraitViewport()
}

export class BattleCameraController {
  private camera: THREE.PerspectiveCamera
  private positions: BattlePositions = {
    player: new THREE.Vector3(),
    enemy: new THREE.Vector3(),
  }

  // Derived helpers (cached on setBattlePositions)
  private midpoint: THREE.Vector3 = new THREE.Vector3()
  private forward: THREE.Vector3 = new THREE.Vector3()  // player→enemy normalised, Y=0
  private side: THREE.Vector3 = new THREE.Vector3()      // perpendicular (right-hand rule)

  // Shot queue
  private queue: BattleCameraShot[] = []
  private currentShot: BattleCameraShot | null = null
  private shotElapsed: number = 0

  // Interpolation targets (used only for non-hardCut shots)
  private targetPos: THREE.Vector3 = new THREE.Vector3()
  private targetLookAt: THREE.Vector3 = new THREE.Vector3()
  private currentPos: THREE.Vector3 = new THREE.Vector3()
  private currentLookAt: THREE.Vector3 = new THREE.Vector3()
  private shotStartPos: THREE.Vector3 = new THREE.Vector3()
  private shotStartLookAt: THREE.Vector3 = new THREE.Vector3()

  // Standalone tween state (used by BattleAnimSync's cameraTween)
  private tweenState: {
    startPos: THREE.Vector3
    startLookAt: THREE.Vector3
    targetPos: THREE.Vector3
    targetLookAt: THREE.Vector3
    startFov: number
    targetFov: number
    duration: number
    elapsed: number
  } | null = null

  // Opening beat: static hold on wideAction before settling on attackerFocus.
  private openingActive: boolean = false
  private openingElapsed: number = 0
  private openingDuration: number = 1.2
  private openingCompleteCallback: (() => void) | null = null

  // Flag: is the controller actively driving the camera?
  private _active: boolean = false

  // Mobile-only camera tuning — null means "auto-detect from pointer type + orientation";
  // set explicitly (debug GUI) to force a mode regardless of the current device/rotation.
  private mobileModeOverride: boolean | null = null

  // Occlusion (CameraOcclusion): keeps each shot's subjects in view
  private occlusion: CameraOcclusion | null = null
  /** Actor ids the current shots frame (never hidden, never blockers). */
  private focusIds: string[] = []
  /** Shot type on screen, for the hold-time recheck. */
  private onScreenType: BattleShotType | null = null
  private recheckTimer = 0

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera
  }

  /** Wire the shared occlusion check (CameraManager does this). */
  setOcclusion(occlusion: CameraOcclusion): void { this.occlusion = occlusion }

  // ============================================================================
  // PUBLIC API
  // ============================================================================

  get active(): boolean { return this._active }
  get busy(): boolean { return this.openingActive || this.currentShot !== null || this.queue.length > 0 }
  get openingPlaying(): boolean { return this.openingActive }

  /** Force mobile shot params on/off; pass null to return to auto-detection. */
  setMobileMode(active: boolean | null): void { this.mobileModeOverride = active }
  get mobileModeActive(): boolean { return this.mobileModeOverride ?? detectMobileDevice() }

  /** Resolve the params table to read from for a shot, based on the active mode. */
  private paramsFor(type: BattleShotType): ShotParams {
    return this.mobileModeActive ? SHOT_PARAMS_MOBILE[type] : SHOT_PARAMS[type]
  }

  private retargetFollowUp: { shot: BattleShotType; wait: number; duration: number } | null = null

  /**
   * Set the battle anchor positions. `focusIds` names the actors standing at
   * them (party actor, enemy); they are never treated as blockers.
   */
  setBattlePositions(player: THREE.Vector3, enemy: THREE.Vector3, focusIds?: string[]): void {
    if (focusIds) this.focusIds = focusIds.filter(Boolean)
    this.positions.player.copy(player)
    this.positions.enemy.copy(enemy)
    this.midpoint.lerpVectors(player, enemy, 0.5)

    this.forward.subVectors(enemy, player)
    this.forward.y = 0
    const len = this.forward.length()
    if (len > 0.001) this.forward.divideScalar(len)
    else this.forward.set(0, 0, 1)

    // Right-hand perpendicular in XZ plane
    this.side.set(-this.forward.z, 0, this.forward.x)
  }

  /** Start the controller — it will now drive the camera each frame. */
  start(): void {
    this._active = true
    this.queue = []
    this.currentShot = null
    this.openingActive = false
  }

  /** Stop the controller and clear queues. */
  stop(): void {
    this._active = false
    this.queue = []
    this.currentShot = null
    this.openingActive = false
    this.openingCompleteCallback = null
    this.onScreenType = null
    this.focusIds = []
    this.occlusion?.clearHidden()
  }

  /** Every battle opens on the wideAction establishing shot, held briefly, then settles on attackerFocus. */
  playOpening(onComplete?: () => void): void {
    this.openingActive = true
    this.openingElapsed = 0
    this.openingCompleteCallback = onComplete ?? null
    this.cutTo('wideAction')
  }

  /** Skip the current opening or shot sequence — immediately finish all pending work. */
  skipSequence(): void {
    if (this.openingActive) {
      this.openingActive = false
      this.cutTo('attackerFocus')
      const cb = this.openingCompleteCallback
      this.openingCompleteCallback = null
      cb?.()
    }
    // Drain remaining shot queue, firing all callbacks instantly
    while (this.currentShot || this.queue.length > 0) {
      if (this.currentShot) {
        const cb = this.currentShot.onComplete
        this.currentShot = null
        cb?.()
      }
      if (this.queue.length > 0) {
        const shot = this.queue.shift()!
        shot.onStart?.()
        shot.onComplete?.()
      }
    }
    this.currentShot = null
  }

  /**
   * Smooth camera tween to a shot type over `duration` seconds.
   * Cancels any in-progress tween.
   */
  tweenTo(type: BattleShotType, duration: number): void {
    const { pose, hide } = this.solveShot(type)
    this.enterShot(type, hide)
    this.tweenState = {
      startPos: this.camera.position.clone(),
      startLookAt: this.currentLookAt.clone(),
      targetPos: pose.pos,
      targetLookAt: pose.lookAt,
      startFov: this.camera.fov,
      targetFov: pose.fov,
      duration: Math.max(duration, 0.01),
      elapsed: 0,
    }
  }

  /**
   * Animated change of target (battle cluster ◀▶): move the anchor positions,
   * sweep the camera onto `focusShot` framing the new enemy, then — when
   * `returnShot` is given — ease back after `hold` seconds. Only call while no
   * shot sequence is playing (player input phases).
   */
  retarget(
    player: THREE.Vector3,
    enemy: THREE.Vector3,
    opts: { focusShot?: BattleShotType; returnShot?: BattleShotType | null; duration?: number; hold?: number; focusIds?: string[] } = {},
  ): void {
    this.setBattlePositions(player, enemy, opts.focusIds)
    const duration = opts.duration ?? 0.4
    this.tweenTo(opts.focusShot ?? 'targetReaction', duration)
    this.retargetFollowUp = opts.returnShot
      ? { shot: opts.returnShot, wait: duration + (opts.hold ?? 0.35), duration: duration + 0.1 }
      : null
  }

  /** Immediately hard-cut to a shot type (no interpolation). */
  cutTo(type: BattleShotType, fovOverride?: number): void {
    this.retargetFollowUp = null
    const { pose, hide } = this.solveShot(type)
    const { pos, lookAt } = pose
    this.enterShot(type, hide)
    this.camera.position.copy(pos)
    this.camera.lookAt(lookAt)
    const fov = fovOverride ?? pose.fov
    if (this.camera.fov !== fov) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
    this.currentPos.copy(pos)
    this.currentLookAt.copy(lookAt)
    this.currentShot = null
    this.tweenState = null  // hard cut cancels any active tween
  }

  /**
   * Instantly preview any shot type without a live battle.
   * Useful for tuning angles in the debug GUI — call this and the camera
   * jumps to the computed position immediately.
   */
  previewShot(type: BattleShotType): void {
    this.cutTo(type)
  }

  /** Return a direct (live) reference to the params for a given shot type
   * from the currently active table (desktop or mobile), so the debug GUI
   * can mutate values and see changes in real time. */
  getShotParams(type: BattleShotType): ShotParams {
    return this.paramsFor(type)
  }

  /** Print a SHOT_PARAMS table to the browser console as JSON so you can copy
   * tweaked values back into the source. Defaults to whichever table is active. */
  printConfig(which: 'active' | 'desktop' | 'mobile' = 'active'): void {
    const table = which === 'mobile' ? SHOT_PARAMS_MOBILE
      : which === 'desktop' ? SHOT_PARAMS
      : (this.mobileModeActive ? SHOT_PARAMS_MOBILE : SHOT_PARAMS)
    const label = which === 'active' ? (this.mobileModeActive ? 'mobile' : 'desktop') : which
    const out: Record<string, object> = {}
    for (const [key, val] of Object.entries(table)) {
      out[key] = { ...val }
    }
    console.log(`⚔️ BattleCameraController SHOT_PARAMS (${label}) — copy into source:`)
    console.log(JSON.stringify(out, null, 2))
  }

  /** Queue a sequence of shots to play in order. */
  playSequence(shots: BattleCameraShot[]): void {
    this.retargetFollowUp = null
    this.tweenState = null  // a running retarget sweep must not stall the queue
    this.queue = [...shots]
    this.currentShot = null
    this.advanceQueue()
  }

  /** Per-frame update — call from CameraManager.update(). */
  update(deltaTime: number): void {
    if (!this._active) return

    // Opening cinematic has priority
    if (this.openingActive) {
      this.updateOpening(deltaTime)
      return
    }

    // Pending return leg of a retarget sweep
    if (this.retargetFollowUp && this.queue.length === 0 && !this.currentShot) {
      this.retargetFollowUp.wait -= deltaTime
      if (this.retargetFollowUp.wait <= 0) {
        const f = this.retargetFollowUp
        this.retargetFollowUp = null
        this.tweenTo(f.shot, f.duration)
      }
    }

    // Standalone tween (driven by BattleAnimSync)
    if (this.tweenState) {
      this.tweenState.elapsed += deltaTime
      const t = Math.min(this.tweenState.elapsed / this.tweenState.duration, 1)
      const eased = easeOutCubic(t)
      this.currentPos.lerpVectors(this.tweenState.startPos, this.tweenState.targetPos, eased)
      this.currentLookAt.lerpVectors(this.tweenState.startLookAt, this.tweenState.targetLookAt, eased)
      this.guardMovingCamera()
      this.camera.position.copy(this.currentPos)
      this.camera.lookAt(this.currentLookAt)
      const fov = THREE.MathUtils.lerp(this.tweenState.startFov, this.tweenState.targetFov, eased)
      if (Math.abs(this.camera.fov - fov) > 0.01) {
        this.camera.fov = fov
        this.camera.updateProjectionMatrix()
      }
      if (t >= 1) this.tweenState = null
      return
    }

    // Process shot queue
    if (this.currentShot) {
      this.shotElapsed += deltaTime
      const t = Math.min(this.shotElapsed / Math.max(this.currentShot.duration, 0.01), 1)

      // Hard-cut shots sit at their target for the hold duration (no lerp).
      // Smooth shots interpolate from start to target.
      const isHardCut = this.currentShot.hardCut !== false // default true
      if (!isHardCut) {
        const eased = easeOutCubic(t)
        this.currentPos.lerpVectors(this.shotStartPos, this.targetPos, eased)
        this.currentLookAt.lerpVectors(this.shotStartLookAt, this.targetLookAt, eased)
        this.guardMovingCamera()
        this.camera.position.copy(this.currentPos)
        this.camera.lookAt(this.currentLookAt)
      }
      // (Hard-cut shots already placed the camera in advanceQueue.)
      else this.recheckHeldShot(deltaTime)

      if (t >= 1) {
        const cb = this.currentShot.onComplete
        this.currentShot = null
        cb?.()
        this.advanceQueue()
      }
    } else if (this.queue.length > 0) {
      // Recover orphaned queue (e.g. opening cinematic overwrote currentShot)
      this.advanceQueue()
    } else {
      // Idle on a cut (command phase): characters can still step into frame
      this.recheckHeldShot(deltaTime)
    }
  }

  // ============================================================================
  // OPENING BEAT
  // ============================================================================

  /** Hold on the wideAction establishing shot, then cut to attackerFocus for the player's first turn. */
  private updateOpening(dt: number): void {
    this.openingElapsed += dt
    if (this.openingElapsed >= this.openingDuration) {
      this.openingActive = false
      this.cutTo('attackerFocus')
      const cb = this.openingCompleteCallback
      this.openingCompleteCallback = null
      cb?.()
    }
  }

  // ============================================================================
  // SHOT QUEUE
  // ============================================================================

  private resolveAnchor(anchor: ShotParams['posAnchor']): THREE.Vector3 {
    const impact = this.positions.player.clone().lerp(this.positions.enemy, 0.75)
    switch (anchor) {
      case 'player': return this.positions.player.clone()
      case 'enemy':  return this.positions.enemy.clone()
      case 'mid':    return this.midpoint.clone()
      case 'impact': return impact
    }
  }

  private advanceQueue(): void {
    if (this.queue.length === 0) {
      this.currentShot = null
      return
    }

    const shot = this.queue.shift()!
    this.currentShot = shot
    this.shotElapsed = 0

    // Compute target for the new shot (occlusion-solved)
    const { pose: computed, hide } = this.solveShot(shot.type)
    this.enterShot(shot.type, hide)
    this.targetPos.copy(computed.pos)
    this.targetLookAt.copy(computed.lookAt)

    // Apply FOV
    const fov = shot.fov ?? computed.fov
    if (this.camera.fov !== fov) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }

    const isHardCut = shot.hardCut !== false // default true
    if (isHardCut) {
      // Instant placement — manga-panel cut
      this.camera.position.copy(computed.pos)
      this.camera.lookAt(computed.lookAt)
      this.currentPos.copy(computed.pos)
      this.currentLookAt.copy(computed.lookAt)
    } else {
      // Snapshot current camera state as the start of interpolation
      this.shotStartPos.copy(this.camera.position)
      this.shotStartLookAt.copy(this.currentLookAt)
    }

    shot.onStart?.()
  }

  // ============================================================================
  // OCCLUSION
  // ============================================================================

  /** Chest and head points of a shot's subjects (player anchor = capsule centre, enemy anchor = feet). */
  private subjectPoints(type: BattleShotType): { points: THREE.Vector3[]; pivot: THREE.Vector3 } {
    const who = SHOT_SUBJECTS[type] ?? 'both'
    const p = this.positions.player
    const e = this.positions.enemy
    const pChest = new THREE.Vector3(p.x, p.y + 0.3, p.z)
    const pHead = new THREE.Vector3(p.x, p.y + 0.75, p.z)
    const eChest = new THREE.Vector3(e.x, e.y + 1.2, e.z)
    const eHead = new THREE.Vector3(e.x, e.y + 1.65, e.z)
    if (who === 'player') return { points: [pChest, pHead], pivot: pChest.clone() }
    if (who === 'enemy') return { points: [eChest, eHead], pivot: eChest.clone() }
    return { points: [pChest, pHead, eChest, eHead], pivot: pChest.clone().lerp(eChest, 0.5) }
  }

  /** Authored pose for a shot, run through the occlusion solver. */
  solveShot(type: BattleShotType): ShotSolution {
    const { pos, lookAt } = this.computeShotPosAndLookAt(type)
    const pose = { pos, lookAt, fov: this.paramsFor(type).fov }
    if (!this.occlusion) return { pose, status: 'clear', hide: [], reason: 'no occlusion' }
    const { points, pivot } = this.subjectPoints(type)
    const solution = this.occlusion.solve({
      pose, subjects: points, pivot, exclude: this.focusIds, mirrorAxis: this.forward,
    })
    return solution
  }

  /** A new shot is on screen: swap the hidden set and restart the hold recheck. */
  private enterShot(type: BattleShotType, hide: string[]): void {
    this.onScreenType = type
    this.recheckTimer = 0
    this.occlusion?.setHidden(hide)
  }

  /** Every frame of a camera move: keep walls out of the path, hide characters crossing it. */
  private guardMovingCamera(): void {
    if (!this.occlusion?.enabled || !this.onScreenType) return
    const { points } = this.subjectPoints(this.onScreenType)
    this.occlusion.clampToLevel(points[0], this.currentPos)
    const blockers = this.occlusion.actorBlockers(this.currentPos, points, this.focusIds)
    if (blockers.length) this.occlusion.addHidden(blockers)
  }

  /**
   * While a cut holds, actors can move (an attacker jumps to its target, a
   * bystander steps in). Hide anyone who now blocks; never move the camera,
   * so a held shot does not jitter.
   */
  private recheckHeldShot(dt: number): void {
    if (!this.occlusion?.enabled || !this.onScreenType) return
    this.recheckTimer -= dt
    if (this.recheckTimer > 0) return
    this.recheckTimer = ACTOR_RECHECK_INTERVAL
    const { points } = this.subjectPoints(this.onScreenType)
    const blockers = this.occlusion.actorBlockers(this.camera.position, points, this.focusIds)
    if (blockers.length) this.occlusion.addHidden(blockers)
  }

  /** Solve every shot type for the current positions (cameraShotReport). Hides nothing. */
  reportShots(): Array<{ shot: BattleShotType; status: string; reason: string; hide: string; ms: string }> {
    const rows: Array<{ shot: BattleShotType; status: string; reason: string; hide: string; ms: string }> = []
    for (const type of Object.keys(SHOT_SUBJECTS) as BattleShotType[]) {
      const t0 = performance.now()
      const s = this.solveShot(type)
      const ms = (performance.now() - t0).toFixed(2)
      rows.push({ shot: type, status: s.status, reason: s.reason, hide: s.hide.join(', '), ms })
    }
    return rows
  }

  getFocusIds(): string[] { return [...this.focusIds] }

  // ============================================================================
  // SHOT TYPE COMPUTATION
  // ============================================================================

  /**
   * Resolve world-space camera pos + lookAt for a shot type, reading all
   * numeric values from the mutable SHOT_PARAMS table so the debug GUI
   * (and console commands) can tweak angles without touching logic code.
   */
  computeShotPosAndLookAt(type: BattleShotType): { pos: THREE.Vector3; lookAt: THREE.Vector3 } {
    const params = this.paramsFor(type)
    const fwd  = this.forward
    const side = this.side

    const posBase = this.resolveAnchor(params.posAnchor)
    const basePosY = posBase.y
    const pos = posBase
      .addScaledVector(fwd,  params.fwdOffset)
      .addScaledVector(side, params.sideOffset)
    pos.y = basePosY + params.heightOffset

    const lookBase = this.resolveAnchor(params.lookAnchor)
    const baseLookY = lookBase.y
    if (params.lookFwdOffset  !== 0) lookBase.addScaledVector(fwd,  params.lookFwdOffset)
    if (params.lookSideOffset !== 0) lookBase.addScaledVector(side, params.lookSideOffset)
    lookBase.y = baseLookY + params.lookHeightOffset

    return { pos, lookAt: lookBase }
  }
}
