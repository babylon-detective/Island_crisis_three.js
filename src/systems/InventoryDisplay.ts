/**
 * InventoryDisplay — the 3-D QUICK MENU (⚡) around the player.
 *
 * Tiers: one ring per category, stacked vertically.
 *   ITEMS      (lower ring)
 *   ABILITIES  (upper ring)
 * Contents and order come from the player's loadout (LoadoutConfig), edited in
 * the Deep Menu: the field loadout for the Quick Menu, the battle loadout for
 * the battle rings.
 *
 * Static highlight: one fixed focus frame sits in front of the player. ◀ ▶
 * spins the active ring so the chosen slot rotates into the frame; ▲ ▼ slides
 * the whole ring stack vertically so the next tier lands in the frame. The
 * highlight itself never moves.
 *
 * Opened by:
 *   field     → J / gamepad X / ⚡ (main.ts) — 'navigation' mode
 *   dialogue  → J during a conversation — Items + Abilities (field loadout). The
 *               ring is anchored in the dialogue shot: half size, with the
 *               highlighted slot on the line between the camera and the NPC.
 *   battle    → the ITM / ABL action icons (BattleSystem) — one tier only;
 *               L / gamepad B / touch B steps back to the action bar.
 */

import * as THREE from 'three'
import { createItemObject, disposeItemObject, itemMaterials } from './ItemModels'
import type { ItemSystem, InventorySlot, ItemEffect } from './ItemSystem'
import type { CameraManager } from './CameraManager'
import type { PlayerController } from './PlayerController'
import type { SoundSystem } from './SoundSystem'
import type { PlayerStatsSystem } from './PlayerStatsSystem'
import { getLoadout, type LoadoutContext } from './LoadoutConfig'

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
  /** Restrict the rings shown (battle ITM → ['items'], ABL → ['abilities']). */
  tiers?: QuickMenuTier[]
  /** Battle mode: receives the chosen item/ability (or none) when the ring closes. */
  onResult?: (result: QuickMenuResult) => void
  /** Centre the ring on another character (a party ally's battle turn). */
  anchor?: { position: THREE.Vector3; yaw: number }
  /** Replace the ABILITIES ring contents (an ally's own signature abilities, in order). */
  abilityEntries?: QuickAbilityEntry[]
  /** EP label for the ABILITIES title when abilityEntries is set (e.g. "Vesper 32/40 EP"). */
  epLabel?: string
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
  /** Index in the vertical stack (0 = bottom). */
  level: number
}

// ─── Constants ───────────────────────────────────────────────────────────────

const CIRCLE_SEGMENTS = 64
const ITEM_MESH_SCALE = 0.35
const SPIN_SPEED = 1.5
const RING_LERP_SPEED = 8.0
const STACK_LERP_SPEED = 9.0
const OVERLAY_Z = 12150
/** Shared ring radius — every tier passes through the same static focus frame. */
const RING_RADIUS = 2.0
/** Height of the static focus frame above the player's feet. */
const FOCUS_Y = 1.25
/** Vertical distance between stacked rings. */
const TIER_SPACING = 1.15
/** Dialogue: ring scale, and where the highlight sits along the camera → NPC view line. */
const DIALOGUE_RING_SCALE = 0.5
const DIALOGUE_FOCUS_DIST = 1.5   // metres in front of the dialogue camera (NPC is ~3.5 m away)
const DIALOGUE_FOCUS_DROP = 0.25  // metres below the view line (keeps the NPC's face clear)
/**
 * Camera-clearance fade: slots on the camera's side of the player (the back of
 * the ring in close shots such as battle 'playerCloseUp') fade out so they never
 * fill the lens. A slot fully hides when it is this close to the camera…
 */
const CAMERA_HIDE_DIST = 1.4
/** …and is fully visible again beyond this distance. */
const CAMERA_CLEAR_DIST = 2.8
const TIER_STYLE: Record<QuickMenuTier, { color: number; title: string }> = {
  items:     { color: 0xffd866, title: 'Items' },
  abilities: { color: 0x9fd8ff, title: 'Abilities' },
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
  /** Ally ABL ring contents for the current open() (null = the player's loadout). */
  private abilityOverride: QuickAbilityEntry[] | null = null
  private epLabelOverride: string | null = null

  private isActive = false
  private mode: QuickMenuMode = 'navigation'
  private root: THREE.Group | null = null
  /** Holds every ring; slides vertically so the active ring meets the focus frame. */
  private stack: THREE.Group | null = null
  private stackCurrentY = 0
  private stackTargetY = 0
  private focusFrame: THREE.Sprite | null = null
  private focusTime = 0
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

  /**
   * Field target mode hook: given a field ability id, enter aiming and return
   * true, or return false to cast it straight away (self / area / NPC verbs).
   */
  private fieldTargeter: ((abilityId: string) => boolean) | null = null
  public setFieldTargeter(fn: (abilityId: string) => boolean): void { this.fieldTargeter = fn }
  public getAbilitySource(): QuickAbilitySource | null { return this.abilitySource }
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
   * Consume one `itemId` and apply its effects (HP via PlayerStats, EP/status via
   * the hook). Used by the ring in the field and by BattleSystem at the "use"
   * beat of the item animation. Returns null if it could not be used.
   */
  public applyItemUse(itemId: string, mode: 'battle' | 'navigation'): ItemEffect[] | null {
    const effects = this.itemSystem.useItem(itemId, mode)
    if (effects === null) return null
    this.playerStats?.applyEffects(effects)
    this.itemEffectHook?.(effects)
    return effects
  }

  /** Ids eligible for the loadout of `ctx` (the Deep Menu editor uses the same lists). */
  public getAvailableIds(ctx: LoadoutContext, tier: QuickMenuTier): string[] {
    if (tier === 'items') {
      const inv = this.itemSystem.getInventory()
      return (ctx === 'battle'
        ? inv.filter(s => s.item.usableIn === 'battle' || s.item.usableIn === 'any')
        : inv
      ).map(s => s.item.id)
    }
    return (this.abilitySource?.list(ctx) ?? []).map(a => a.id)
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

    if (mode === 'battle') this.cameraManager.battleCutTo('playerCloseUp')

    this.abilityOverride = options.abilityEntries ?? null
    this.epLabelOverride = options.epLabel ?? null
    this.frontYaw = options.anchor?.yaw ?? this.playerController.getFacingYaw()
    this.root = new THREE.Group()
    if (options.anchor) {
      // Ally positions are at the feet; the player's is the capsule centre.
      this.root.position.copy(options.anchor.position)
      this.root.position.y += 0.9
    } else {
      this.root.position.copy(this.playerController.getPosition())
    }
    this.root.position.y += 0.05
    if (mode === 'dialogue') this.anchorInDialogueShot(this.root)
    this.scene.add(this.root)
    this.stack = new THREE.Group()
    this.root.add(this.stack)

    let tiers: QuickMenuTier[] = !this.abilitySource ? ['items'] : ['items', 'abilities']
    if (options.tiers?.length) tiers = tiers.filter(t => options.tiers!.includes(t))
    if (tiers.length === 0) tiers = ['items']
    this.rings = tiers.map((t, i) => this.createRing(t, i))
    const startTier = options.startTier ?? this.memory[mode].tier
    this.activeRing = Math.max(0, this.rings.findIndex(r => r.tier === startTier))
    for (const ring of this.rings) {
      this.populateRing(ring)
      ring.selected = Math.min(this.memory[mode].index[ring.tier] ?? 0, ring.slots.length - 1)
      this.computeTargetYaw(ring)
      ring.currentYaw = ring.targetYaw
      ring.group.rotation.y = ring.currentYaw
    }
    this.computeStackTarget()
    this.stackCurrentY = this.stackTargetY
    this.stack.position.y = this.stackCurrentY

    this.focusFrame = this.makeFocusFrame()
    this.focusFrame.position.set(Math.sin(this.frontYaw) * RING_RADIUS, FOCUS_Y, Math.cos(this.frontYaw) * RING_RADIUS)
    this.root.add(this.focusFrame)
    this.focusTime = 0

    this.buildOverlay()
    this.refreshHighlight()
    this.bindInput()
    console.log(`⚡ Quick menu opened (${mode})`)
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
    if (this.focusFrame) {
      this.focusFrame.material.map?.dispose()
      this.focusFrame.material.dispose()
      this.focusFrame = null
    }
    if (this.root) this.scene.remove(this.root)
    this.root = null
    this.stack = null
    this.removeOverlay()
    this.unbindInput()

    if (this.mode === 'battle' && this.pendingResult.type === 'none') {
      this.cameraManager.battleCutTo('attackerFocus')
    }

    const result = this.pendingResult
    const onResult = this.onResultCallback
    const onClose = this.onCloseCallback
    this.onResultCallback = null
    this.onCloseCallback = null
    onResult?.(result)
    onClose?.()
    console.log('⚡ Quick menu closed')
  }

  /**
   * Dialogue: the player is behind the dialogue camera, so the ring is placed in
   * the shot instead — scaled down, its front (highlight) slot on the camera →
   * NPC view line, and the rest of the ring extending away from the camera.
   */
  private anchorInDialogueShot(root: THREE.Group): void {
    const cam = this.cameraManager.getCamera()
    const camPos = cam.getWorldPosition(new THREE.Vector3())
    const dir = cam.getWorldDirection(new THREE.Vector3())
    const flat = new THREE.Vector3(dir.x, 0, dir.z)
    if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1)
    flat.normalize()
    const s = DIALOGUE_RING_SCALE
    const focus = camPos.clone().addScaledVector(dir, DIALOGUE_FOCUS_DIST)
    focus.y -= DIALOGUE_FOCUS_DROP
    // Front slot faces back toward the camera.
    this.frontYaw = Math.atan2(-flat.x, -flat.z)
    root.scale.setScalar(s)
    root.position.copy(focus).addScaledVector(flat, RING_RADIUS * s)
    root.position.y = focus.y - FOCUS_Y * s
  }

  /** Spin slot objects, ease rings toward their selection and the stack toward the focus frame. */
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
    if (this.stack) {
      this.stackCurrentY += (this.stackTargetY - this.stackCurrentY) * Math.min(1, STACK_LERP_SPEED * dt)
      this.stack.position.y = this.stackCurrentY
    }
    this.applyCameraClearance()
    if (this.focusFrame) {
      this.focusTime += dt
      const pulse = 1 + Math.sin(this.focusTime * 4) * 0.05
      this.focusFrame.scale.setScalar(1.05 * pulse)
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

  /** Battle only: L / gamepad B / touch B — step back to the action bar. */
  public handleBackInput(): boolean {
    if (!this.isActive || this.isPaused() || this.mode !== 'battle') return false
    this.pendingResult = { type: 'none' }
    this.close()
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
      case 'KeyL':
        if (this.mode !== 'battle') return
        if (!e.repeat) this.handleBackInput()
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
    const next = Math.max(0, Math.min(this.rings.length - 1, this.activeRing + (dir > 0 ? 1 : -1)))
    if (next === this.activeRing) {
      this.soundSystem?.playUISfx('dud')
      return
    }
    this.activeRing = next
    this.computeStackTarget()
    this.refreshHighlight()
    this.soundSystem?.playUISfx('hover')
  }

  /** Slide the stack so the active ring's slots sit at the focus height. */
  private computeStackTarget(): void {
    const ring = this.rings[this.activeRing]
    this.stackTargetY = ring ? FOCUS_Y - ring.level * TIER_SPACING : 0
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
      this.pendingResult = { type: 'none' }
      this.close()
      return
    }
    if (slot.kind === 'item' && slot.item) this.useItem(ring, slot.item)
    else if (slot.kind === 'ability' && slot.ability) this.useAbility(slot.ability)
  }

  private useItem(ring: Ring, slot: InventorySlot): void {
    if (this.mode === 'battle') {
      // Battle: validate only — BattleSystem consumes it at the "use" beat of the animation.
      if (!this.itemSystem.canUse(slot.item.id, 'battle')) {
        this.soundSystem?.playUISfx('dud')
        this.flashStatus(`Can't use ${slot.item.name} here.`)
        return
      }
      this.soundSystem?.playUISfx('confirm')
      this.pendingResult = { type: 'item', itemId: slot.item.id }
      this.close()
      return
    }
    const effects = this.applyItemUse(slot.item.id, 'navigation')
    if (effects === null) {
      this.soundSystem?.playUISfx('dud')
      this.flashStatus(`Can't use ${slot.item.name} here.`)
      return
    }
    this.soundSystem?.playUISfx('confirm')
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
    // Close first so the world unfreezes and the cast plays out in view.
    this.close()
    // Abilities that aim at things go through target mode (choose, then cast)
    if (this.fieldTargeter?.(entry.id)) return
    const res = this.abilitySource.castField(entry.id)
    this.soundSystem?.playUISfx(res.ok ? 'confirm' : 'dud')
  }

  // ── Rings ────────────────────────────────────────────────────────────────

  private createRing(tier: QuickMenuTier, level: number): Ring {
    const style = TIER_STYLE[tier]
    const group = new THREE.Group()
    group.position.y = level * TIER_SPACING
    const verts: number[] = []
    for (let i = 0; i <= CIRCLE_SEGMENTS; i++) {
      const a = (i / CIRCLE_SEGMENTS) * Math.PI * 2
      verts.push(Math.cos(a) * RING_RADIUS, -0.6, Math.sin(a) * RING_RADIUS)
    }
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
    const line = new THREE.LineLoop(geom, new THREE.LineBasicMaterial({ color: style.color, transparent: true, opacity: 0.45 }))
    group.add(line)
    this.stack!.add(group)
    return {
      tier, title: style.title, color: style.color, slots: [], selected: 0, group, line,
      objects: [], labels: [], currentYaw: 0, targetYaw: 0, level,
    }
  }

  private loadoutContext(): LoadoutContext {
    return this.mode === 'battle' ? 'battle' : 'field'
  }

  private buildSlots(tier: QuickMenuTier): RingSlot[] {
    const closeTitle = this.mode === 'battle' ? '↩ Back' : '↩ Close'
    const close: RingSlot = { kind: 'close', key: 'close', title: closeTitle, desc: '' }
    const ctx = this.loadoutContext()
    if (tier === 'items') {
      const inv = this.itemSystem.getInventory()
      const ids = getLoadout(ctx, 'items', this.getAvailableIds(ctx, 'items'))
      const slots: RingSlot[] = ids
        .map(id => inv.find(s => s.item.id === id))
        .filter((s): s is InventorySlot => !!s)
        .map(item => ({
          kind: 'item', key: item.item.id, item,
          title: `${item.item.icon} ${item.item.name}`,
          desc: `${item.item.description}${item.item.stackable ? ` (x${item.quantity})` : ''}`,
        }))
      return [...slots, close]
    }
    const list = this.abilityOverride ?? this.abilitySource?.list(ctx) ?? []
    const ids = this.abilityOverride ? list.map(a => a.id) : getLoadout(ctx, 'abilities', list.map(a => a.id))
    const slots: RingSlot[] = ids
      .map(id => list.find(a => a.id === id))
      .filter((a): a is QuickAbilityEntry => !!a)
      .map(a => ({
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
      const x = Math.cos(angle) * RING_RADIUS
      const z = Math.sin(angle) * RING_RADIUS
      const obj = this.makeSlotObject(slot)
      obj.position.set(x, 0, z)
      ring.objects.push(obj)
      ring.group.add(obj)
      const badge = slot.item && slot.item.item.stackable && slot.item.quantity > 1 ? `x${slot.item.quantity}`
        : slot.ability ? `${slot.ability.cost}` : null
      if (badge) {
        const label = this.makeTextSprite(badge, slot.ability ? '#9fd8ff' : '#ffd866', 22)
        label.position.set(x, 0.55, z)
        ring.labels.push(label)
        ring.group.add(label)
      }
    })
  }

  private makeSlotObject(slot: RingSlot): THREE.Object3D {
    if (slot.kind === 'item' && slot.item) {
      const mat = new THREE.MeshStandardMaterial({ color: slot.item.item.color, roughness: 0.5, metalness: 0.3, flatShading: true })
      // GLB model from public/models/items once loaded; re-apply highlight then
      const mesh = createItemObject(slot.item.item, { primitiveMaterial: mat, onModel: () => this.refreshHighlight() })
      mesh.userData.isItem = true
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

  /** The static highlight: a soft glowing frame that never moves while the rings do. */
  private makeFocusFrame(): THREE.Sprite {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const ctx = canvas.getContext('2d')!
    const g = ctx.createRadialGradient(64, 64, 34, 64, 64, 62)
    g.addColorStop(0, 'rgba(255,240,180,0)')
    g.addColorStop(0.55, 'rgba(255,230,150,0.15)')
    g.addColorStop(0.8, 'rgba(255,230,150,0.9)')
    g.addColorStop(1, 'rgba(255,230,150,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 128, 128)
    const mat = new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false, depthTest: false,
      blending: THREE.AdditiveBlending,
    })
    const sprite = new THREE.Sprite(mat)
    sprite.renderOrder = 999
    sprite.scale.setScalar(1.05)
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
      if (obj.userData.isItem) {
        disposeItemObject(obj)
      } else if (obj instanceof THREE.Mesh) {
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
        if (obj.userData.isItem) {
          for (const m of itemMaterials(obj)) {
            if (!(m instanceof THREE.MeshStandardMaterial)) continue
            // Remember the authored glow (model emissive, glass opacity) once
            m.userData.baseEmissive ??= m.emissive.getHex()
            m.userData.baseEmissiveIntensity ??= m.emissiveIntensity
            m.userData.baseOpacity ??= m.opacity
            m.emissive.set(sel ? ring.color : m.userData.baseEmissive)
            m.emissiveIntensity = sel ? 0.4 : m.userData.baseEmissiveIntensity
            m.transparent = true
          }
          obj.userData.baseOpacity = activeTier ? 1 : 0.35
        } else if (obj instanceof THREE.Sprite) {
          const blocked = ring.slots[i]?.blockedReason
          obj.userData.baseOpacity = (activeTier ? 1 : 0.3) * (blocked ? 0.5 : 1)
        }
        obj.userData.selected = sel
      })
      for (const l of ring.labels) l.userData.baseOpacity = activeTier ? 1 : 0.3
    })
    this.applyCameraClearance()
    const active = this.rings[this.activeRing]
    if (this.focusFrame && active) this.focusFrame.material.color.set(active.color)
    this.updateInfo()
  }

  /**
   * Fade out slots (and their badges) that sit between the camera and the
   * player or come too close to the lens, so nothing from the back of the ring
   * eclipses the view. The highlighted slot sits in front of the player — on
   * the far side from the camera — so it is never affected.
   */
  private applyCameraClearance(): void {
    if (!this.root) return
    const cam = this.cameraManager.getCamera()
    const camPos = cam.getWorldPosition(this.tmpCam)
    // Ring centre at focus height, in world space (root may be scaled in dialogue).
    const center = this.root.localToWorld(this.tmpCenter.set(0, FOCUS_Y, 0))
    const playerDist = camPos.distanceTo(center)
    const s = this.root.scale.x
    const hideDist = CAMERA_HIDE_DIST * s
    const clearDist = CAMERA_CLEAR_DIST * s
    const fade = (obj: THREE.Object3D): void => {
      const base = (obj.userData.baseOpacity as number | undefined) ?? 1
      let vis = 1
      if (!obj.userData.selected) {
        const d = obj.getWorldPosition(this.tmpObj).distanceTo(camPos)
        // Too close to the lens
        vis = THREE.MathUtils.smoothstep(d, hideDist, clearDist)
        // On the camera's side of the ring centre: fade by how far toward the camera it is
        const ahead = (playerDist - d) / (RING_RADIUS * s)
        if (ahead > 0) vis = Math.min(vis, 1 - THREE.MathUtils.smoothstep(ahead, 0.15, 0.6))
      }
      if (obj.userData.isItem) {
        for (const m of itemMaterials(obj)) m.opacity = base * vis * ((m.userData.baseOpacity as number | undefined) ?? 1)
      } else {
        const mat = (obj as THREE.Mesh | THREE.Sprite).material as THREE.Material | undefined
        if (mat) mat.opacity = base * vis
      }
      obj.visible = vis > 0.02
    }
    for (const ring of this.rings) {
      ring.objects.forEach(fade)
      // Badges follow their slot: badge i belongs to the slot at the same angle — match by proximity.
      for (const l of ring.labels) {
        const owner = ring.objects.find(o => Math.abs(o.position.x - l.position.x) < 1e-3 && Math.abs(o.position.z - l.position.z) < 1e-3)
        l.userData.selected = owner?.userData.selected ?? false
        fade(l)
      }
    }
  }

  private tmpCam = new THREE.Vector3()
  private tmpCenter = new THREE.Vector3()
  private tmpObj = new THREE.Vector3()

  private updateInfo(): void {
    const ring = this.rings[this.activeRing]
    if (!ring || !this.overlayName || !this.overlayDesc) return
    const slot = ring.slots[ring.selected]
    if (this.overlayTitle) {
      const tabs = [...this.rings].reverse()
        .map(r => (r === ring ? `▸ ${r.title.toUpperCase()} ◂` : r.title.toUpperCase()))
        .join('   ')
      const ep = ring.tier === 'abilities' && this.abilitySource ? `   ·   ${this.epLabelOverride ?? this.abilitySource.getEPLabel()}` : ''
      this.overlayTitle.textContent = `${tabs}${ep}`
    }
    if (this.statusTimer === null) {
      this.overlayName.textContent = slot?.title ?? ''
      this.overlayDesc.textContent = slot?.desc ?? ''
      this.overlayDesc.style.color = slot?.blockedReason ? '#c98f8f' : '#b9d0d8'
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
    panel.append(this.overlayName, this.overlayDesc)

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
    this.overlayRoot = this.overlayTitle = this.overlayName = this.overlayDesc = null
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
