/**
 * InventoryDisplay — the 3-D QUICK MENU around the player (J / gamepad X).
 *
 * Tiers: one ring per category, stacked vertically.
 *   ITEMS      (lower ring) — every inventory slot.
 *   ABILITIES  (upper ring) — abilities for the current loop:
 *                field mode  → abilities with a field expression,
 *                battle mode → abilities with a battle expression.
 *
 * Controls (no cancel button — every ring ends with a "Close" slot):
 *   ← → / A D      move within the active ring
 *   ↑ ↓ / W S      switch ring (tier)
 *   K / gamepad A  confirm the highlighted slot
 *   J / gamepad X  toggle the quick menu (handled by main.ts)
 *   Touch          ◀ ▶ / ▲ ▼ buttons, Use button, or swipe
 *
 * Navigation mode: keeps the live camera; freezesWorld() tells the game loop
 *   to suspend player/NPC simulation. Field abilities are cast on confirm and
 *   the ring closes on success so the effect is visible.
 * Battle mode: camera cuts to the player; choosing an item or an ability
 *   closes the ring and reports a QuickMenuResult to the caller (BattleSystem).
 * Dialogue mode: items only.
 */

import * as THREE from 'three'
import { createItemGeometry } from './ItemSystem'
import type { ItemSystem, InventorySlot } from './ItemSystem'
import type { CameraManager } from './CameraManager'
import type { PlayerController } from './PlayerController'
import type { SoundSystem } from './SoundSystem'
import type { PlayerStatsSystem } from './PlayerStatsSystem'

type ActiveInputMode = 'touch' | 'gamepad' | 'keyboard' | 'mouse'
export type QuickMenuMode = 'navigation' | 'battle' | 'dialogue'
export type QuickMenuTier = 'items' | 'abilities'

/** What the player picked when the ring closed (battle mode). */
export type QuickMenuResult =
  | { type: 'none' }
  | { type: 'item'; itemId: string }
  | { type: 'ability'; abilityId: string }

export interface QuickAbilityEntry {
  id: string
  name: string
  icon: string
  color: number
  cost: number
  summary: string
  /** Null when castable now, otherwise the reason it is not. */
  blockedReason: string | null
}

/** Supplies the ABILITIES tier — implemented by AbilityRuntime glue in main.ts. */
export interface QuickAbilitySource {
  list(context: 'field' | 'battle'): QuickAbilityEntry[]
  castField(id: string): { ok: boolean; message: string }
  getEPLabel(): string
}

export interface QuickMenuOpenOptions {
  startTier?: QuickMenuTier
  /** Battle mode: receives the chosen item/ability (or none) when the ring closes. */
  onResult?: (result: QuickMenuResult) => void
}

interface RingSlot {
  kind: 'item' | 'ability' | 'close'
  key: string
  title: string
  desc: string
  blockedReason?: string | null
  item?: InventorySlot
  ability?: QuickAbilityEntry
}

interface Ring {
  tier: QuickMenuTier
  title: string
  color: number
  slots: RingSlot[]
  selected: number
  group: THREE.Group
  line: THREE.LineLoop
  objects: THREE.Object3D[]
  labels: THREE.Sprite[]
  currentYaw: number
  targetYaw: number
  radius: number
  y: number
}

// ─── Constants ───────────────────────────────────────────────────────────────

const CIRCLE_SEGMENTS = 64
const ITEM_MESH_SCALE = 0.35
const SPIN_SPEED = 1.5
const RING_LERP_SPEED = 8.0
const OVERLAY_Z = 12150
const TIER_LAYOUT: Record<QuickMenuTier, { radius: number; y: number; color: number; title: string }> = {
  items:     { radius: 2.2, y: 1.0, color: 0xffd866, title: 'Items' },
  abilities: { radius: 1.8, y: 2.15, color: 0x9fd8ff, title: 'Abilities' },
}

// ─── InventoryDisplay (quick menu) ───────────────────────────────────────────

export class InventoryDisplay {
  private scene: THREE.Scene
  private itemSystem: ItemSystem
  private cameraManager: CameraManager
  private playerController: PlayerController
  private isPaused: () => boolean = () => false
  private soundSystem: SoundSystem | null = null
  private playerStats: PlayerStatsSystem | null = null
  private abilitySource: QuickAbilitySource | null = null

  private isActive = false
  private mode: QuickMenuMode = 'navigation'
  private root: THREE.Group | null = null
  private rings: Ring[] = []
  private activeRing = 0
  private frontYaw = 0
  /** Remembered tier/slot per mode so reopening lands where the player left off. */
  private memory: Record<QuickMenuMode, { tier: QuickMenuTier; index: Partial<Record<QuickMenuTier, number>> }> = {
    navigation: { tier: 'items', index: {} },
    battle: { tier: 'items', index: {} },
    dialogue: { tier: 'items', index: {} },
  }

  // DOM overlay
  private overlayRoot: HTMLDivElement | null = null
  private overlayTitle: HTMLDivElement | null = null
  private overlayName: HTMLDivElement | null = null
  private overlayDesc: HTMLDivElement | null = null
  private overlayHint: HTMLDivElement | null = null
  private statusTimer: number | null = null

  private inputMode: ActiveInputMode = 'keyboard'
  private boundKeyDown: ((e: KeyboardEvent) => void) | null = null
  private boundKeyUp: ((e: KeyboardEvent) => void) | null = null
  private confirmConsumed = false
  private touchStartX = 0
  private touchStartY = 0
  private boundDocTouchStart: ((e: TouchEvent) => void) | null = null
  private boundDocTouchEnd: ((e: TouchEvent) => void) | null = null

  private onCloseCallback: (() => void) | null = null
  private onResultCallback: ((r: QuickMenuResult) => void) | null = null
  private pendingResult: QuickMenuResult = { type: 'none' }

  /** Extra item-effect handling (EP restore, status cures) owned by other systems. */
  private itemEffectHook: ((effects: Array<{ stat: string; value: number }>) => void) | null = null

  constructor(
    scene: THREE.Scene,
    itemSystem: ItemSystem,
    cameraManager: CameraManager,
    playerController: PlayerController,
  ) {
    this.scene = scene
    this.itemSystem = itemSystem
    this.cameraManager = cameraManager
    this.playerController = playerController
  }

  public setPauseChecker(isPaused: () => boolean): void { this.isPaused = isPaused }
  public setSoundSystem(sound: SoundSystem): void { this.soundSystem = sound }
  public setPlayerStats(stats: PlayerStatsSystem): void { this.playerStats = stats }
  public setAbilitySource(source: QuickAbilitySource): void { this.abilitySource = source }
  public setItemEffectHook(fn: (effects: Array<{ stat: string; value: number }>) => void): void { this.itemEffectHook = fn }

  /** True when the display should suspend player/NPC simulation (navigation mode only). */
  public freezesWorld(): boolean { return this.isActive && this.mode === 'navigation' }
  public isInventoryActive(): boolean { return this.isActive }
  public getMode(): QuickMenuMode { return this.mode }
  public setInputMode(mode: ActiveInputMode): void {
    this.inputMode = mode
    this.updateInfo()
  }

  public toggle(): void {
    if (this.isPaused()) return
    if (this.isActive) this.close()
    else this.open()
  }

  /**
   * Open the quick menu.
   * @param mode     'navigation' keeps the live camera; 'battle'/'dialogue' cut to the player.
   * @param onClose  fired after the ring closes (any reason).
   */
  public open(mode: QuickMenuMode = 'navigation', onClose?: () => void, options: QuickMenuOpenOptions = {}): void {
    if (this.isActive) return
    this.isActive = true
    this.mode = mode
    this.onCloseCallback = onClose ?? null
    this.onResultCallback = options.onResult ?? null
    this.pendingResult = { type: 'none' }
    this.soundSystem?.playUISfx('menuOpen')

    if (mode === 'battle' || mode === 'dialogue') this.cameraManager.battleCutTo('playerCloseUp')

    this.frontYaw = this.playerController.getFacingYaw()
    this.root = new THREE.Group()
    this.root.position.copy(this.playerController.getPosition())
    this.root.position.y += 0.05
    this.scene.add(this.root)

    const tiers: QuickMenuTier[] = mode === 'dialogue' || !this.abilitySource ? ['items'] : ['items', 'abilities']
    this.rings = tiers.map(t => this.createRing(t))
    const startTier = options.startTier ?? this.memory[mode].tier
    this.activeRing = Math.max(0, this.rings.findIndex(r => r.tier === startTier))
    for (const ring of this.rings) {
      this.populateRing(ring)
      ring.selected = Math.min(this.memory[mode].index[ring.tier] ?? 0, ring.slots.length - 1)
      this.computeTargetYaw(ring)
      ring.currentYaw = ring.targetYaw
      ring.group.rotation.y = ring.currentYaw
    }

    this.buildOverlay()
    this.refreshHighlight()
    this.bindInput()
    console.log(`🎒 Quick menu opened (${mode})`)
  }

  public close(): void {
    if (!this.isActive) return
    this.isActive = false
    this.soundSystem?.playUISfx('menuClose')

    const mem = this.memory[this.mode]
    const ring = this.rings[this.activeRing]
    if (ring) mem.tier = ring.tier
    for (const r of this.rings) mem.index[r.tier] = r.selected

    for (const r of this.rings) this.disposeRing(r)
    this.rings = []
    if (this.root) this.scene.remove(this.root)
    this.root = null
    this.removeOverlay()
    this.unbindInput()

    if (this.mode === 'battle' && this.pendingResult.type !== 'ability') {
      this.cameraManager.battleCutTo('attackerFocus')
    }

    const result = this.pendingResult
    const onResult = this.onResultCallback
    const onClose = this.onCloseCallback
    this.onResultCallback = null
    this.onCloseCallback = null
    onResult?.(result)
    onClose?.()
    console.log('🎒 Quick menu closed')
  }

  /** Spin slot objects and ease every ring toward its selection. */
  public update(dt: number): void {
    if (!this.isActive) return
    for (const ring of this.rings) {
      let delta = ring.targetYaw - ring.currentYaw
      delta = ((delta + Math.PI) % (Math.PI * 2)) - Math.PI
      if (delta < -Math.PI) delta += Math.PI * 2
      ring.currentYaw += delta * Math.min(1, RING_LERP_SPEED * dt)
      ring.group.rotation.y = ring.currentYaw
      for (const obj of ring.objects) {
        if (obj instanceof THREE.Mesh) {
          obj.rotation.y += SPIN_SPEED * dt
          obj.rotation.x += SPIN_SPEED * 0.3 * dt
        }
      }
    }
  }

  // ── Public input API (gamepad / touch routing from main.ts) ─────────────

  /** Left/right within the active ring. */
  public handleNavigateInput(dir: number): boolean {
    if (!this.isActive || this.isPaused()) return false
    this.navigate(dir)
    return true
  }

  /** Up/down between rings (dir > 0 = up). */
  public handleTierInput(dir: number): boolean {
    if (!this.isActive || this.isPaused()) return false
    this.switchTier(dir)
    return true
  }

  public handleConfirmInput(): boolean {
    if (!this.isActive || this.isPaused()) return false
    this.confirmSelected()
    return true
  }

  // ── Keyboard / touch ─────────────────────────────────────────────────────

  private bindInput(): void {
    this.boundKeyDown = (e: KeyboardEvent) => this.handleKey(e)
    this.boundKeyUp = (e: KeyboardEvent) => { if (e.code === 'KeyK') this.confirmConsumed = false }
    window.addEventListener('keydown', this.boundKeyDown, true)
    window.addEventListener('keyup', this.boundKeyUp, true)

    this.boundDocTouchStart = (e: TouchEvent) => {
      this.touchStartX = e.changedTouches[0].clientX
      this.touchStartY = e.changedTouches[0].clientY
    }
    this.boundDocTouchEnd = (e: TouchEvent) => {
      if (!this.isActive || this.isPaused()) return
      if (this.touchStartY < window.innerHeight * 0.65) return
      const dx = e.changedTouches[0].clientX - this.touchStartX
      const dy = e.changedTouches[0].clientY - this.touchStartY
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) this.navigate(dx < 0 ? 1 : -1)
      else if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) this.switchTier(dy < 0 ? 1 : -1)
    }
    document.addEventListener('touchstart', this.boundDocTouchStart, { passive: true })
    document.addEventListener('touchend', this.boundDocTouchEnd, { passive: true })
  }

  private unbindInput(): void {
    if (this.boundKeyDown) window.removeEventListener('keydown', this.boundKeyDown, true)
    if (this.boundKeyUp) window.removeEventListener('keyup', this.boundKeyUp, true)
    if (this.boundDocTouchStart) document.removeEventListener('touchstart', this.boundDocTouchStart)
    if (this.boundDocTouchEnd) document.removeEventListener('touchend', this.boundDocTouchEnd)
    this.boundKeyDown = this.boundKeyUp = null
    this.boundDocTouchStart = this.boundDocTouchEnd = null
    this.confirmConsumed = false
  }

  private handleKey(e: KeyboardEvent): void {
    if (!this.isActive || this.isPaused()) return
    switch (e.code) {
      case 'ArrowLeft': case 'KeyA': this.navigate(-1); break
      case 'ArrowRight': case 'KeyD': this.navigate(1); break
      case 'ArrowUp': case 'KeyW': this.switchTier(1); break
      case 'ArrowDown': case 'KeyS': this.switchTier(-1); break
      case 'KeyK':
        if (!this.confirmConsumed) {
          this.confirmConsumed = true
          this.confirmSelected()
        }
        break
      // J (toggle), I, Enter (pause), F2 … pass through to main.
      default: return
    }
    // Window capture phase: the ring owns these keys, so battle / dialogue /
    // player listeners on document never see them.
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  // ── Navigation ───────────────────────────────────────────────────────────

  private navigate(dir: number): void {
    const ring = this.rings[this.activeRing]
    if (!ring || ring.slots.length <= 1) {
      this.soundSystem?.playUISfx('dud')
      return
    }
    ring.selected = (ring.selected + dir + ring.slots.length) % ring.slots.length
    this.computeTargetYaw(ring)
    this.refreshHighlight()
    this.soundSystem?.playUISfx('itemHighlight')
  }

  private switchTier(dir: number): void {
    if (this.rings.length <= 1) {
      this.soundSystem?.playUISfx('dud')
      return
    }
    // Rings are ordered bottom → top, so "up" means a higher index.
    this.activeRing = Math.max(0, Math.min(this.rings.length - 1, this.activeRing + (dir > 0 ? 1 : -1)))
    this.refreshHighlight()
    this.soundSystem?.playUISfx('hover')
  }

  private computeTargetYaw(ring: Ring): void {
    const n = ring.slots.length
    if (n === 0) return
    const a = (ring.selected / n) * Math.PI * 2 - Math.PI / 2
    ring.targetYaw = a - Math.PI / 2 + this.frontYaw
  }

  // ── Confirm ──────────────────────────────────────────────────────────────

  private confirmSelected(): void {
    const ring = this.rings[this.activeRing]
    const slot = ring?.slots[ring.selected]
    if (!ring || !slot) return
    if (slot.kind === 'close') {
      this.close()
      return
    }
    if (slot.kind === 'item' && slot.item) this.useItem(ring, slot.item)
    else if (slot.kind === 'ability' && slot.ability) this.useAbility(slot.ability)
  }

  private useItem(ring: Ring, slot: InventorySlot): void {
    const useMode = this.mode === 'dialogue' ? 'navigation' : this.mode
    const effects = this.itemSystem.useItem(slot.item.id, useMode)
    if (effects === null) {
      this.soundSystem?.playUISfx('dud')
      this.flashStatus(`Can't use ${slot.item.name} here.`)
      return
    }
    this.soundSystem?.playUISfx('confirm')
    this.playerStats?.applyEffects(effects)
    this.itemEffectHook?.(effects)

    if (this.mode === 'battle') {
      // Using an item spends the turn.
      this.pendingResult = { type: 'item', itemId: slot.item.id }
      this.close()
      return
    }
    this.flashStatus(`Used ${slot.item.name}!`)
    this.populateRing(ring)
    ring.selected = Math.min(ring.selected, ring.slots.length - 1)
    this.computeTargetYaw(ring)
    ring.currentYaw = ring.targetYaw
    this.refreshHighlight()
  }

  private useAbility(entry: QuickAbilityEntry): void {
    if (entry.blockedReason) {
      this.soundSystem?.playUISfx('dud')
      this.flashStatus(entry.blockedReason)
      return
    }
    if (this.mode === 'battle') {
      this.soundSystem?.playUISfx('confirm')
      this.pendingResult = { type: 'ability', abilityId: entry.id }
      this.close()
      return
    }
    if (!this.abilitySource) return
    // Close first so the world unfreezes and the effect plays out in view.
    this.close()
    const res = this.abilitySource.castField(entry.id)
    this.soundSystem?.playUISfx(res.ok ? 'confirm' : 'dud')
  }

  // ── Rings ────────────────────────────────────────────────────────────────

  private createRing(tier: QuickMenuTier): Ring {
    const layout = TIER_LAYOUT[tier]
    const group = new THREE.Group()
    const verts: number[] = []
    for (let i = 0; i <= CIRCLE_SEGMENTS; i++) {
      const a = (i / CIRCLE_SEGMENTS) * Math.PI * 2
      verts.push(Math.cos(a) * layout.radius, layout.y - 0.6, Math.sin(a) * layout.radius)
    }
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
    const line = new THREE.LineLoop(geom, new THREE.LineBasicMaterial({ color: layout.color, transparent: true, opacity: 0.45 }))
    group.add(line)
    this.root!.add(group)
    return {
      tier, title: layout.title, color: layout.color, slots: [], selected: 0, group, line,
      objects: [], labels: [], currentYaw: 0, targetYaw: 0, radius: layout.radius, y: layout.y,
    }
  }

  private buildSlots(tier: QuickMenuTier): RingSlot[] {
    const close: RingSlot = { kind: 'close', key: 'close', title: '↩ Close', desc: 'Close the quick menu.' }
    if (tier === 'items') {
      const slots: RingSlot[] = this.itemSystem.getInventory().map(item => ({
        kind: 'item', key: item.item.id, item,
        title: `${item.item.icon} ${item.item.name}`,
        desc: `${item.item.description}${item.item.stackable ? ` (x${item.quantity})` : ''}`,
      }))
      return [...slots, close]
    }
    const context = this.mode === 'battle' ? 'battle' : 'field'
    const slots: RingSlot[] = (this.abilitySource?.list(context) ?? []).map(a => ({
      kind: 'ability', key: a.id, ability: a, blockedReason: a.blockedReason,
      title: `${a.icon} ${a.name}  ·  ${a.cost} EP`,
      desc: a.blockedReason ? `${a.summary}  —  ${a.blockedReason}` : a.summary,
    }))
    return [...slots, close]
  }

  private populateRing(ring: Ring): void {
    this.clearRingObjects(ring)
    ring.slots = this.buildSlots(ring.tier)
    const n = ring.slots.length
    ring.slots.forEach((slot, i) => {
      const angle = (i / n) * Math.PI * 2 - Math.PI / 2
      const x = Math.cos(angle) * ring.radius
      const z = Math.sin(angle) * ring.radius
      const obj = this.makeSlotObject(slot)
      obj.position.set(x, ring.y, z)
      ring.objects.push(obj)
      ring.group.add(obj)
      const badge = slot.item && slot.item.item.stackable && slot.item.quantity > 1 ? `x${slot.item.quantity}`
        : slot.ability ? `${slot.ability.cost}` : null
      if (badge) {
        const label = this.makeTextSprite(badge, slot.ability ? '#9fd8ff' : '#ffd866', 22)
        label.position.set(x, ring.y + 0.55, z)
        ring.labels.push(label)
        ring.group.add(label)
      }
    })
  }

  private makeSlotObject(slot: RingSlot): THREE.Object3D {
    if (slot.kind === 'item' && slot.item) {
      const mat = new THREE.MeshStandardMaterial({ color: slot.item.item.color, roughness: 0.5, metalness: 0.3, flatShading: true })
      const mesh = new THREE.Mesh(createItemGeometry(slot.item.item.shape), mat)
      mesh.scale.setScalar(ITEM_MESH_SCALE)
      mesh.userData.baseScale = ITEM_MESH_SCALE
      return mesh
    }
    const icon = slot.kind === 'close' ? '↩' : slot.ability!.icon
    const sprite = this.makeIconSprite(icon, slot.ability ? slot.ability.color : 0xcccccc)
    sprite.userData.baseScale = 0.55
    sprite.scale.setScalar(0.55)
    return sprite
  }

  private makeIconSprite(icon: string, ringColor: number): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const ctx = canvas.getContext('2d')!
    ctx.beginPath()
    ctx.arc(64, 64, 58, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(10,16,28,0.75)'
    ctx.fill()
    ctx.lineWidth = 6
    ctx.strokeStyle = `#${ringColor.toString(16).padStart(6, '0')}`
    ctx.stroke()
    ctx.font = '64px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#fff'
    ctx.fillText(icon, 64, 70)
    const mat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false })
    return new THREE.Sprite(mat)
  }

  private makeTextSprite(text: string, color: string, px: number): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 32
    const ctx = canvas.getContext('2d')!
    ctx.font = `bold ${px}px monospace`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = color
    ctx.fillText(text, 32, 16)
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false }))
    sprite.scale.set(0.5, 0.25, 1)
    return sprite
  }

  private clearRingObjects(ring: Ring): void {
    for (const obj of [...ring.objects, ...ring.labels]) {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose()
        ;(obj.material as THREE.Material).dispose()
      } else if (obj instanceof THREE.Sprite) {
        obj.material.map?.dispose()
        obj.material.dispose()
      }
      obj.parent?.remove(obj)
    }
    ring.objects = []
    ring.labels = []
  }

  private disposeRing(ring: Ring): void {
    this.clearRingObjects(ring)
    ring.line.geometry.dispose()
    ;(ring.line.material as THREE.Material).dispose()
    ring.group.parent?.remove(ring.group)
  }

  // ── Highlight + info ─────────────────────────────────────────────────────

  private refreshHighlight(): void {
    this.rings.forEach((ring, ri) => {
      const activeTier = ri === this.activeRing
      ;(ring.line.material as THREE.LineBasicMaterial).opacity = activeTier ? 0.7 : 0.15
      ring.objects.forEach((obj, i) => {
        const sel = activeTier && i === ring.selected
        const base = (obj.userData.baseScale as number) ?? ITEM_MESH_SCALE
        obj.scale.setScalar(base * (sel ? 1.6 : activeTier ? 1 : 0.75))
        if (obj instanceof THREE.Mesh) {
          const mat = obj.material as THREE.MeshStandardMaterial
          mat.emissive.set(sel ? ring.color : 0x000000)
          mat.emissiveIntensity = sel ? 0.4 : 0
          mat.transparent = !activeTier
          mat.opacity = activeTier ? 1 : 0.35
        } else if (obj instanceof THREE.Sprite) {
          const blocked = ring.slots[i]?.blockedReason
          obj.material.opacity = (activeTier ? 1 : 0.3) * (blocked ? 0.5 : 1)
        }
      })
      for (const l of ring.labels) l.material.opacity = activeTier ? 1 : 0.3
    })
    this.updateInfo()
  }

  private updateInfo(): void {
    const ring = this.rings[this.activeRing]
    if (!ring || !this.overlayName || !this.overlayDesc) return
    const slot = ring.slots[ring.selected]
    if (this.overlayTitle) {
      const tabs = [...this.rings].reverse()
        .map(r => (r === ring ? `▸ ${r.title.toUpperCase()} ◂` : r.title.toUpperCase()))
        .join('   ')
      const ep = ring.tier === 'abilities' && this.abilitySource ? `   ·   ${this.abilitySource.getEPLabel()}` : ''
      this.overlayTitle.textContent = `${tabs}${ep}`
    }
    if (this.statusTimer === null) {
      this.overlayName.textContent = slot?.title ?? ''
      this.overlayDesc.textContent = slot?.desc ?? ''
      this.overlayDesc.style.color = slot?.blockedReason ? '#c98f8f' : '#b9d0d8'
    }
    if (this.overlayHint) {
      const nav = this.inputMode === 'gamepad' ? '← → Select · ↑ ↓ Ring'
        : this.inputMode === 'touch' ? 'Swipe ◀▶ select · ▲▼ ring' : 'A/D Select · W/S Ring'
      const confirm = this.inputMode === 'gamepad' ? 'A Confirm' : this.inputMode === 'touch' ? 'Tap Use' : 'K Confirm'
      const toggle = this.inputMode === 'gamepad' ? 'X Close' : this.inputMode === 'touch' ? '↩ Close' : 'J Close'
      this.overlayHint.textContent = `${nav}  •  ${confirm}  •  ${toggle}`
    }
  }

  // ── DOM overlay (mobile-first) ───────────────────────────────────────────

  private buildOverlay(): void {
    this.removeOverlay()
    const root = document.createElement('div')
    root.id = 'inventory-overlay'
    root.style.cssText =
      `position:fixed;inset:0;z-index:${OVERLAY_Z};pointer-events:none;` +
      'font-family:"Courier New",monospace;color:#eee;user-select:none;' +
      'opacity:0;transition:opacity 0.25s ease;'

    this.overlayTitle = document.createElement('div')
    this.overlayTitle.style.cssText =
      'position:absolute;top:max(20px,env(safe-area-inset-top));left:0;right:0;text-align:center;' +
      'color:#ffd866;font-size:clamp(11px,3.2vw,15px);font-weight:bold;letter-spacing:2px;padding:0 64px;'
    root.appendChild(this.overlayTitle)

    // Bottom panel stays pass-through so touch camera-look keeps working; only buttons take input.
    const panel = document.createElement('div')
    panel.style.cssText =
      'position:absolute;bottom:0;left:50%;transform:translateX(-50%);' +
      'width:min(420px,calc(100vw - 24px));pointer-events:none;box-sizing:border-box;' +
      'background:linear-gradient(to top,rgba(0,0,0,0.88),rgba(0,0,0,0.55) 80%,transparent);' +
      'border-radius:14px 14px 0 0;padding:20px 16px max(12px,env(safe-area-inset-bottom));text-align:center;'

    this.overlayName = document.createElement('div')
    this.overlayName.style.cssText = 'font-size:clamp(14px,4.4vw,18px);color:#ffd866;font-weight:bold;margin-bottom:6px;'
    this.overlayDesc = document.createElement('div')
    this.overlayDesc.style.cssText = 'font-size:clamp(12px,3.6vw,14px);color:#b9d0d8;margin-bottom:10px;min-height:2.4em;'
    this.overlayHint = document.createElement('div')
    this.overlayHint.style.cssText = 'font-size:11px;color:#888;letter-spacing:1px;'
    panel.append(this.overlayName, this.overlayDesc, this.overlayHint)

    const row = document.createElement('div')
    row.style.cssText = 'display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:10px;pointer-events:auto;'
    const mkBtn = (label: string, onPress: () => void, primary = false): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.textContent = label
      btn.style.cssText =
        `background:${primary ? 'rgba(255,216,102,0.15)' : 'rgba(255,255,255,0.05)'};` +
        `border:1px solid ${primary ? 'rgba(255,216,102,0.45)' : 'rgba(255,255,255,0.15)'};` +
        'border-radius:8px;color:#ffd866;font-size:16px;font-weight:bold;cursor:pointer;min-height:44px;' +
        'font-family:"Courier New",monospace;touch-action:manipulation;-webkit-tap-highlight-color:transparent;'
      btn.addEventListener('pointerdown', ev => {
        ev.stopPropagation()
        ev.preventDefault()
        onPress()
      })
      return btn
    }
    row.append(
      mkBtn('◀', () => this.navigate(-1)),
      mkBtn('▼', () => this.switchTier(-1)),
      mkBtn('Use', () => this.confirmSelected(), true),
      mkBtn('▲', () => this.switchTier(1)),
      mkBtn('▶', () => this.navigate(1)),
    )
    panel.appendChild(row)
    root.appendChild(panel)
    document.body.appendChild(root)
    this.overlayRoot = root
    requestAnimationFrame(() => { if (this.overlayRoot) this.overlayRoot.style.opacity = '1' })
  }

  private removeOverlay(): void {
    if (this.statusTimer !== null) window.clearTimeout(this.statusTimer)
    this.statusTimer = null
    this.overlayRoot?.remove()
    this.overlayRoot = this.overlayTitle = this.overlayName = this.overlayDesc = this.overlayHint = null
  }

  private flashStatus(msg: string): void {
    if (!this.overlayDesc) return
    if (this.statusTimer !== null) window.clearTimeout(this.statusTimer)
    this.overlayDesc.textContent = msg
    this.overlayDesc.style.color = '#ffd866'
    this.statusTimer = window.setTimeout(() => {
      this.statusTimer = null
      this.updateInfo()
    }, 1100)
  }
}
