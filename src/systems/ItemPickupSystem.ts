/**
 * ItemPickupSystem — world item collection, layered on ItemSystem + SpawnSystem.
 *
 * Flow:
 *   idle      → player walks near a spawned pickup
 *   prompt    → '!' floats above the player's head; confirm (J / Space / A / tap) picks up
 *   animating → loot is rolled + added to inventory, 'pick_up' clip plays, item title above head
 *   showcase  → item mesh floats centre-screen with its title; confirm dismisses → idle
 *
 * While animating/showcase the game loop freezes world simulation (isBusy()).
 * All timers advance via update(dt), so the global pause freezes this system too.
 */

import * as THREE from 'three'
import { createItemGeometry } from './ItemSystem'
import type { ItemSystem, ItemDefinition } from './ItemSystem'
import type { SpawnSystem } from './SpawnSystem'
import type { PlayerController } from './PlayerController'
import type { CameraManager } from './CameraManager'
import type { CharacterAnimationSystem } from './CharacterAnimationSystem'
import type { SoundSystem } from './SoundSystem'
import type { InputTraceSource } from './InputTrace'

type PickupState = 'idle' | 'prompt' | 'animating' | 'showcase'
type ActiveInputMode = 'touch' | 'gamepad' | 'keyboard' | 'mouse'

const PLAYER_ANIM_ID = 'player'
const PICK_UP_CLIP = 'pick_up'
const FALLBACK_ANIM_SECONDS = 1.4
const HEAD_CLEARANCE = 0.45
const SHOWCASE_DISTANCE = 2.4
const SHOWCASE_SCALE = 0.55
const OVERLAY_Z = 12160

export interface ItemPickupDeps {
  scene: THREE.Scene
  itemSystem: ItemSystem
  spawnSystem: SpawnSystem
  playerController: PlayerController
  cameraManager: CameraManager
  characterAnimationSystem: CharacterAnimationSystem
  /** Locks/unlocks the player's locomotion animation state machine. */
  setPlayerAnimLocked: (locked: boolean) => void
}

export class ItemPickupSystem {
  private deps: ItemPickupDeps
  private soundSystem: SoundSystem | null = null
  private isPaused: () => boolean = () => false
  private inputMode: ActiveInputMode = 'keyboard'

  private state: PickupState = 'idle'
  private nearestSpawnId: string | null = null
  private animTimer = 0
  private elapsed = 0

  private pickedItem: ItemDefinition | null = null
  private pickedQty = 0

  // 3-D
  private alertSprite: THREE.Sprite
  private titleSprite: THREE.Sprite | null = null
  private showcaseMesh: THREE.Mesh | null = null

  // DOM
  private overlayRoot: HTMLDivElement
  private touchPrompt: HTMLDivElement
  private showcaseTitle: HTMLDivElement
  private showcaseHint: HTMLDivElement

  private boundKeyDown = (e: KeyboardEvent) => this.handleKey(e)

  constructor(deps: ItemPickupDeps) {
    this.deps = deps

    this.alertSprite = this.makeTextSprite('!', { font: 'bold 96px "Courier New", monospace', color: '#ffd866', height: 0.6 })
    this.alertSprite.visible = false
    deps.scene.add(this.alertSprite)

    this.overlayRoot = document.createElement('div')
    this.overlayRoot.id = 'item-pickup-overlay'
    this.overlayRoot.style.cssText =
      `position:fixed;inset:0;z-index:${OVERLAY_Z};pointer-events:none;` +
      'font-family:"Courier New",monospace;user-select:none;'

    this.touchPrompt = document.createElement('div')
    this.touchPrompt.textContent = 'PICK UP'
    this.touchPrompt.style.cssText =
      'position:absolute;right:16px;bottom:calc(56px + env(safe-area-inset-bottom, 0px));' +
      'color:#ffd866;font-size:18px;letter-spacing:2px;padding:10px 18px;display:none;' +
      'pointer-events:auto;cursor:pointer;touch-action:manipulation;text-shadow:0 2px 18px rgba(0,0,0,0.95);'
    const onPromptTap = (e: Event) => {
      if (e.cancelable) e.preventDefault()
      e.stopPropagation()
      this.handleActionButton('touch')
    }
    this.touchPrompt.addEventListener('touchend', onPromptTap, { passive: false })
    this.touchPrompt.addEventListener('click', onPromptTap)
    this.overlayRoot.appendChild(this.touchPrompt)

    this.showcaseTitle = document.createElement('div')
    this.showcaseTitle.style.cssText =
      'position:absolute;left:0;right:0;top:calc(50% - 150px);text-align:center;display:none;' +
      'color:#ffd866;font-size:22px;font-weight:bold;letter-spacing:3px;text-transform:uppercase;' +
      'text-shadow:0 2px 18px rgba(0,0,0,0.95);'
    this.overlayRoot.appendChild(this.showcaseTitle)

    this.showcaseHint = document.createElement('div')
    this.showcaseHint.style.cssText =
      'position:absolute;left:0;right:0;top:calc(50% + 120px);text-align:center;display:none;' +
      'color:#eefcff;font-size:14px;letter-spacing:2px;text-shadow:0 2px 12px rgba(0,0,0,0.95);'
    this.overlayRoot.appendChild(this.showcaseHint)

    // Tap/click anywhere dismisses the showcase (enabled only during showcase).
    const onOverlayTap = (e: Event) => {
      if (this.state !== 'showcase') return
      if (e.cancelable) e.preventDefault()
      this.handleConfirmInput(e.type === 'touchend' ? 'touch' : 'mouse')
    }
    this.overlayRoot.addEventListener('touchend', onOverlayTap, { passive: false })
    this.overlayRoot.addEventListener('click', onOverlayTap)

    document.body.appendChild(this.overlayRoot)
    document.addEventListener('keydown', this.boundKeyDown)
  }

  // ── Wiring ──────────────────────────────────────────────────────────────

  setSoundSystem(sound: SoundSystem): void { this.soundSystem = sound }
  setPauseChecker(fn: () => boolean): void { this.isPaused = fn }
  setInputMode(mode: ActiveInputMode): void {
    this.inputMode = mode
    this.refreshTouchPrompt()
  }

  /** True while the pickup sequence owns the screen (world simulation should freeze). */
  isBusy(): boolean {
    return this.state === 'animating' || this.state === 'showcase'
  }

  // ── Frame update ────────────────────────────────────────────────────────

  /**
   * @param canPrompt false while another modal (dialogue, battle, menu, inventory) is active.
   */
  update(dt: number, canPrompt: boolean): void {
    this.elapsed += dt

    if (this.state === 'idle' || this.state === 'prompt') {
      const nearest = canPrompt ? this.deps.spawnSystem.findNearestPickup(this.deps.playerController.getPosition()) : null
      this.nearestSpawnId = nearest
      this.setState(nearest ? 'prompt' : 'idle')
    }

    if (this.state === 'prompt') {
      this.placeAboveHead(this.alertSprite, Math.sin(this.elapsed * 4) * 0.06)
    }

    if (this.state === 'animating') {
      if (this.titleSprite) this.placeAboveHead(this.titleSprite, 0)
      this.animTimer -= dt
      if (this.animTimer <= 0) this.enterShowcase()
    }

    if (this.state === 'showcase') {
      if (this.titleSprite) this.placeAboveHead(this.titleSprite, 0)
      this.updateShowcaseMesh(dt)
    }
  }

  // ── Input ───────────────────────────────────────────────────────────────

  /** Contextual confirm from PlayerController (after battle/dialogue declined). */
  handleActionButton(source: InputTraceSource = 'system'): boolean {
    if (this.isPaused()) return false
    if (this.state === 'prompt' && this.nearestSpawnId) {
      return this.beginPickup(this.nearestSpawnId)
    }
    if (this.state === 'showcase') return this.handleConfirmInput(source)
    return this.isBusy()
  }

  /** Confirm while the sequence is running (gamepad / keyboard / tap). */
  handleConfirmInput(_source: InputTraceSource = 'system'): boolean {
    if (this.isPaused()) return false
    if (this.state === 'showcase') {
      this.finish()
      return true
    }
    return this.isBusy()
  }

  private handleKey(e: KeyboardEvent): void {
    if (this.state !== 'showcase' || e.repeat || this.isPaused()) return
    if (e.code === 'KeyJ' || e.code === 'Space') {
      e.preventDefault()
      this.handleConfirmInput('keyboard')
    }
  }

  // ── Sequence ────────────────────────────────────────────────────────────

  private beginPickup(spawnId: string): boolean {
    const rolled = this.deps.spawnSystem.collectRolled(spawnId)
    if (!rolled) return false
    const def = this.deps.itemSystem.getDefinition(rolled.itemId)
    if (!def) return false

    this.pickedItem = def
    this.pickedQty = rolled.quantity
    this.nearestSpawnId = null
    this.soundSystem?.playUISfx('confirm')

    this.titleSprite = this.makeTextSprite(this.formatTitle(def, rolled.quantity), {
      font: 'bold 48px "Courier New", monospace', color: '#ffffff', height: 0.32,
    })
    this.deps.scene.add(this.titleSprite)

    this.animTimer = this.playPickUpAnimation()
    this.setState('animating')
    return true
  }

  /** Plays the pick_up clip once; returns its duration in seconds. */
  private playPickUpAnimation(): number {
    const anim = this.deps.characterAnimationSystem
    this.deps.setPlayerAnimLocked(true)
    const action = anim.getAction(PLAYER_ANIM_ID, PICK_UP_CLIP)
    if (!action) {
      anim.crossfadeTo(PLAYER_ANIM_ID, PICK_UP_CLIP)
      return FALLBACK_ANIM_SECONDS
    }
    action.setLoop(THREE.LoopOnce, 1)
    action.clampWhenFinished = true
    // crossfadeTo early-outs when the clip is already current (back-to-back pickups).
    if (anim.getCurrentClip(PLAYER_ANIM_ID) === PICK_UP_CLIP) action.reset().play()
    else anim.crossfadeTo(PLAYER_ANIM_ID, PICK_UP_CLIP)
    const ts = Math.abs(action.timeScale) || 1
    return action.getClip().duration / ts
  }

  private enterShowcase(): void {
    if (!this.pickedItem) {
      this.finish()
      return
    }
    const mat = new THREE.MeshStandardMaterial({
      color: this.pickedItem.color,
      emissive: this.pickedItem.color,
      emissiveIntensity: 0.45,
      depthTest: false,
      fog: false,
    })
    this.showcaseMesh = new THREE.Mesh(createItemGeometry(this.pickedItem.shape), mat)
    this.showcaseMesh.scale.setScalar(SHOWCASE_SCALE)
    this.showcaseMesh.renderOrder = 1000
    this.deps.scene.add(this.showcaseMesh)
    this.updateShowcaseMesh(0)

    this.showcaseTitle.textContent = this.formatTitle(this.pickedItem, this.pickedQty)
    this.showcaseTitle.style.display = 'block'
    this.showcaseHint.textContent = this.getConfirmHint()
    this.showcaseHint.style.display = 'block'
    this.overlayRoot.style.pointerEvents = 'auto'
    this.soundSystem?.playUISfx('menuOpen')
    this.setState('showcase')
  }

  private finish(): void {
    this.disposeMesh(this.showcaseMesh)
    this.showcaseMesh = null
    this.disposeSprite(this.titleSprite)
    this.titleSprite = null
    this.showcaseTitle.style.display = 'none'
    this.showcaseHint.style.display = 'none'
    this.overlayRoot.style.pointerEvents = 'none'
    this.pickedItem = null
    this.pickedQty = 0

    this.deps.characterAnimationSystem.crossfadeTo(PLAYER_ANIM_ID, 'idle', 0.25)
    this.deps.setPlayerAnimLocked(false)
    this.deps.playerController.flushKeys()
    this.soundSystem?.playUISfx('menuClose')
    this.setState('idle')
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private setState(next: PickupState): void {
    if (this.state === next) return
    this.state = next
    this.alertSprite.visible = next === 'prompt'
    this.refreshTouchPrompt()
  }

  private refreshTouchPrompt(): void {
    this.touchPrompt.style.display = this.state === 'prompt' && this.inputMode === 'touch' ? 'block' : 'none'
  }

  private placeAboveHead(obj: THREE.Object3D, bob: number): void {
    const pos = this.deps.playerController.getPosition()
    const halfHeight = this.deps.playerController.getConfig().height / 2
    obj.position.set(pos.x, pos.y + halfHeight + HEAD_CLEARANCE + bob, pos.z)
  }

  private updateShowcaseMesh(dt: number): void {
    if (!this.showcaseMesh) return
    const camera = this.deps.cameraManager.getCamera()
    const forward = new THREE.Vector3()
    camera.getWorldDirection(forward)
    this.showcaseMesh.position.copy(camera.position).addScaledVector(forward, SHOWCASE_DISTANCE)
    this.showcaseMesh.position.y += Math.sin(this.elapsed * 2) * 0.05
    this.showcaseMesh.rotation.y += dt * 1.5
    this.showcaseMesh.rotation.x += dt * 0.45
  }

  private formatTitle(def: ItemDefinition, qty: number): string {
    return qty > 1 ? `${def.name} x${qty}` : def.name
  }

  private getConfirmHint(): string {
    switch (this.inputMode) {
      case 'touch': return '[Tap to continue]'
      case 'gamepad': return '[Press A to continue]'
      default: return '[Press J to continue]'
    }
  }

  private makeTextSprite(text: string, opts: { font: string; color: string; height: number }): THREE.Sprite {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    ctx.font = opts.font
    const pad = 16
    const width = Math.ceil(ctx.measureText(text).width) + pad * 2
    const fontPx = parseInt(/(\d+)px/.exec(opts.font)?.[1] ?? '48', 10)
    canvas.width = width
    canvas.height = fontPx + pad * 2
    ctx.font = opts.font
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineWidth = Math.max(4, fontPx / 10)
    ctx.strokeStyle = 'rgba(0,0,0,0.85)'
    ctx.strokeText(text, canvas.width / 2, canvas.height / 2)
    ctx.fillStyle = opts.color
    ctx.fillText(text, canvas.width / 2, canvas.height / 2)

    const texture = new THREE.CanvasTexture(canvas)
    texture.minFilter = THREE.LinearFilter
    const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, fog: false })
    const sprite = new THREE.Sprite(material)
    sprite.scale.set(opts.height * (canvas.width / canvas.height), opts.height, 1)
    sprite.renderOrder = 999
    return sprite
  }

  private disposeSprite(sprite: THREE.Sprite | null): void {
    if (!sprite) return
    sprite.removeFromParent()
    sprite.material.map?.dispose()
    sprite.material.dispose()
  }

  private disposeMesh(mesh: THREE.Mesh | null): void {
    if (!mesh) return
    mesh.removeFromParent()
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
  }

  dispose(): void {
    document.removeEventListener('keydown', this.boundKeyDown)
    this.disposeSprite(this.alertSprite)
    this.disposeSprite(this.titleSprite)
    this.disposeMesh(this.showcaseMesh)
    this.overlayRoot.remove()
  }
}
