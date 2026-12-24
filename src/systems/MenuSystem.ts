import * as THREE from 'three'
import type { CameraManager } from './CameraManager'
import type { PlayerController } from './PlayerController'
import type { SoundSystem } from './SoundSystem'
import { PartyTurntable, type TurntableModelSource } from './party/PartyTurntable'
import { type BattleActionId, BATTLE_ACTION_DEFS, getBattleActionOrder, moveBattleAction, resetBattleActionOrder } from './BattleActionConfig'

// ============================================================================
// MENU EVENT STATE SYSTEM
//
// The Menu Event is a distinct game state that:
//   - Pauses world gameplay (player movement, NPC AI) but NOT the clock
//   - Hides all world geometry (land, ocean, NPCs, lights)
//   - Sets a black background
//   - Positions the camera in front of the player avatar (character screen view)
//   - Shows a top-anchored swipeable card carousel for in-game data
//
// Triggers (the same control opens AND closes — there is no cancel button):
//   - Keyboard:  I toggle · A/D ← → cards · W/S ↑ ↓ rows · K confirm
//   - Gamepad:   Y toggle · d-pad/stick ◀▶ cards · ▲▼ rows · A confirm
//   - Mobile:    ≡ button (upper-right) · swipe left/right · tap rows
//
// Card system:
//   - addCard(MenuCard) registers new data screens at runtime
//   - Default cards: VITALS, COMBAT
//   - Cards are full-width, top-anchored — player avatar always visible below
// ============================================================================

/**
 * A data screen inside the Menu card carousel.
 * Implement `build()` to return inner HTML rendered inside the card body.
 * The footer (navigation, dots, close hint) is managed by MenuSystem.
 */
export interface MenuCard {
  id: string
  title: string
  /** Returns inner HTML for this card. Called each time the menu opens. */
  build(stats: PlayerMenuStats): string
  /** Optional: wire up interactive behavior after build() HTML is inserted into the DOM. */
  onMount?(cardEl: HTMLDivElement, stats: PlayerMenuStats): void
  /** Optional row navigation (W/S, d-pad ▲▼) while this card is shown. Return true if consumed. */
  onNavigate?(dir: number): boolean
  /** Optional universal confirm (K / gamepad A) while this card is shown. Return true if consumed. */
  onConfirm?(): boolean
  /**
   * Optional: the character the wide Deep Menu's centre stage should show.
   * `focused` is true while this card has the highlight. The first card that
   * returns a subject wins; with none, the stage shows the Player.
   */
  stageSubject?(focused: boolean): { key: string; look: string | null; color: string } | null
}

export type MenuInputMode = 'keyboard' | 'mouse' | 'gamepad' | 'touch'

/**
 * Reliable tap for Deep Menu card controls (mouse + touch). Uses pointer events
 * instead of `click`: mobile browsers drop the synthesized click when the
 * finger drifts slightly or the card re-renders mid-tap. A press that moves
 * more than 10 px (a scroll) is ignored; the browser also cancels the pointer
 * when it starts scrolling, so scrolling a card never triggers a row.
 */
export function bindMenuTap(el: HTMLElement, onTap: (ev: PointerEvent) => void): void {
  let startX = 0
  let startY = 0
  let pointerId: number | null = null
  el.style.touchAction = 'pan-y'
  el.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return
    pointerId = ev.pointerId
    startX = ev.clientX
    startY = ev.clientY
  })
  el.addEventListener('pointercancel', () => { pointerId = null })
  el.addEventListener('pointerup', ev => {
    if (pointerId !== ev.pointerId) return
    pointerId = null
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) return
    ev.preventDefault()
    ev.stopPropagation()
    onTap(ev)
  })
}

export interface PlayerMenuStats {
  hp: number
  maxHp: number
  mp: number
  maxMp: number
  level: number
  exp: number
  maxExp: number
  attack: number
  defense: number
  speed: number
  luck: number
  name: string
}

export class MenuSystem {
  private isActive = false

  private scene: THREE.Scene
  private cameraManager: CameraManager
  private playerController: PlayerController

  // Scene visibility snapshot — restored on close
  private savedVisibility: Map<string, boolean> = new Map()
  private savedBackground: THREE.Color | THREE.Texture | null = null

  // Dedicated menu lighting (soft showcase)
  private menuAmbient: THREE.AmbientLight | null = null

  // DOM
  private panelRoot: HTMLDivElement | null = null
  private cardTrack: HTMLDivElement | null = null
  private cardTitleEl: HTMLSpanElement | null = null
  private dotsEl: HTMLDivElement | null = null
  private inputMode: MenuInputMode = 'keyboard'

  // Card carousel
  private cards: MenuCard[] = []
  private currentCardIndex = 0
  /** Card body elements in card order (carousel track children, or wide-layout panels). */
  private cardEls: HTMLDivElement[] = []

  // Wide layout (laptop / monitor): all cards around a centre stage
  private wide = false
  private wideQuery: MediaQueryList | null = null
  private onWideQueryChange: (() => void) | null = null
  private stageCanvas: HTMLCanvasElement | null = null
  private stageTurntable: PartyTurntable | null = null
  private stageKey: string | null = null
  private stageModelSource: TurntableModelSource | null = null

  // Input — keyboard listener removed on close; touch swipe delta
  private boundMenuKeyDown: ((e: KeyboardEvent) => void) | null = null
  private touchStartX = 0

  // Playtime tracking
  /** Accumulated game-time in milliseconds. Updated via update(deltaTime), so it
   *  automatically freezes when the game loop's pause guard skips update calls. */
  private gameTimeMs: number = 0
  /** Throttle: last value of gameTimeMs (in whole seconds) that was written to the DOM. */
  private lastDisplayedSec: number = -1
  private timerEl: HTMLDivElement | null = null

  // Stats applied at open time (can be updated between opens)
  private stats: Partial<PlayerMenuStats> = {}
  private isPaused: () => boolean = () => false
  private soundSystem: SoundSystem | null = null
  private setOceanVisible: ((visible: boolean) => void) | null = null

  constructor(
    scene: THREE.Scene,
    cameraManager: CameraManager,
    playerController: PlayerController,
  ) {
    this.scene = scene
    this.cameraManager = cameraManager
    this.playerController = playerController
    this.initDefaultCards()
  }

  public setSoundSystem(sound: SoundSystem): void {
    this.soundSystem = sound
  }

  public setOceanVisibility(setVisible: (visible: boolean) => void): void {
    this.setOceanVisible = setVisible
  }

  /** Global pause sits above the menu: while it returns true, menu input is ignored. */
  public setPauseChecker(isPaused: () => boolean): void {
    this.isPaused = isPaused
  }

  // ============================================================================
  // PUBLIC API
  // ============================================================================

  public isMenuActive(): boolean {
    return this.isActive
  }

  public setStats(stats: Partial<PlayerMenuStats>): void {
    this.stats = stats
  }

  /**
   * Register a new data screen.
   * Cards appear in registration order (or at `index`) and are navigated with ← →.
   * Safe to call before or after the menu is first opened.
   */
  public addCard(card: MenuCard, index?: number): void {
    if (index === undefined || index < 0 || index >= this.cards.length) this.cards.push(card)
    else this.cards.splice(index, 0, card)
  }

  public setInputMode(mode: MenuInputMode): void {
    this.inputMode = mode
  }

  /** Models for the wide layout's centre stage (same source as the PARTY card turntable). */
  public setStageModelSource(source: TurntableModelSource): void {
    this.stageModelSource = source
  }

  // ── Input API (keyboard handled internally; gamepad routed from main) ────

  /** ◀ ▶ — previous / next card. */
  public handleCardNavigate(dir: number): boolean {
    if (!this.isActive || this.isPaused()) return false
    this.navigateCard(dir > 0 ? 1 : -1)
    return true
  }

  /** ▲ ▼ — rows inside the current card (if the card is interactive). */
  public handleRowNavigate(dir: number): boolean {
    if (!this.isActive || this.isPaused()) return false
    const consumed = this.cards[this.currentCardIndex]?.onNavigate?.(dir > 0 ? 1 : -1) ?? false
    if (consumed) this.soundSystem?.playUISfx('hover')
    if (consumed) this.scrollSelectionIntoView()
    // Cards without rows (VITALS, COMBAT…): ▲▼ scroll the card itself, so a held
    // d-pad / stick (InputSystem hold-to-repeat) scrolls through long content.
    else return this.scrollCurrentCard(dir > 0 ? 1 : -1)
    return consumed
  }

  /** Scroll the current card's body by one step. False when it cannot scroll further. */
  private scrollCurrentCard(dir: number): boolean {
    const cardEl = this.cardEls[this.currentCardIndex]
    if (!cardEl || cardEl.scrollHeight <= cardEl.clientHeight + 1) return false
    const before = cardEl.scrollTop
    cardEl.scrollTop = before + dir * 56
    return cardEl.scrollTop !== before
  }

  /** Universal confirm on the highlighted row of the current card. */
  public handleConfirm(): boolean {
    if (!this.isActive || this.isPaused()) return false
    const consumed = this.cards[this.currentCardIndex]?.onConfirm?.() ?? false
    if (consumed) this.soundSystem?.playUISfx('click')
    if (consumed) this.scrollSelectionIntoView()
    return consumed
  }

  /**
   * Keep the highlighted row ([data-selected]) visible inside the current
   * card's scroll area. Manual offset math — scrollIntoView would also shift
   * the horizontal card carousel.
   */
  private scrollSelectionIntoView(): void {
    const cardEl = this.cardEls[this.currentCardIndex]
    const sel = cardEl?.querySelector<HTMLElement>('[data-selected="1"]')
    if (!cardEl || !sel) return
    const top = sel.getBoundingClientRect().top - cardEl.getBoundingClientRect().top + cardEl.scrollTop
    const bottom = top + sel.offsetHeight
    const pad = 8
    if (top - pad < cardEl.scrollTop) cardEl.scrollTop = Math.max(0, top - pad)
    else if (bottom + pad > cardEl.scrollTop + cardEl.clientHeight) cardEl.scrollTop = bottom + pad - cardEl.clientHeight
  }

  /** Open the Menu Event state. */
  public open(stats?: Partial<PlayerMenuStats>): void {
    if (this.isActive) return
    this.isActive = true
    this.soundSystem?.playUISfx('menuOpen')

    if (stats) this.stats = stats

    const playerMesh = this.playerController.getMesh()
    const playerPos = this.playerController.getPosition()
    const playerYaw = playerMesh.rotation.y

    // -- Build the set of all player mesh descendants so we can keep them visible --
    const playerUuids = new Set<string>()
    playerMesh.traverse(obj => playerUuids.add(obj.uuid))

    // -- Snapshot and hide all scene objects not belonging to the player --
    this.savedVisibility.clear()
    this.scene.traverse((object) => {
      if (object === this.scene) return
      if (playerUuids.has(object.uuid)) return
      this.savedVisibility.set(object.uuid, object.visible)
      if (object.visible) object.visible = false
    })

    // Ensure the player avatar remains fully visible
    playerMesh.visible = true
    playerMesh.traverse(child => { child.visible = true })

    // -- Black background --
    this.savedBackground = this.scene.background as THREE.Color | THREE.Texture | null
    this.scene.background = new THREE.Color(0x000000)
    this.setOceanVisible?.(false)

    // -- Soft ambient lighting for the isolated player avatar --
    // No scene PointLight — the character shader has its own lighting uniforms.
    // A bright PointLight here causes harsh white projection on standard-material parts.
    this.menuAmbient = new THREE.AmbientLight(0x9090b0, 0.5)
    this.scene.add(this.menuAmbient)

    // -- Record session start on first open --
    // (no-op now — time is accumulated via update(deltaTime) instead)

    // -- Position the dedicated menu camera --
    this.cameraManager.enterMenuMode(playerPos, playerYaw)

    // -- Show DOM stat panels --
    this.showPanels()

    console.log('📋 Menu Event opened')
  }

  /** Close the Menu Event state. */
  public close(): void {
    if (!this.isActive) return
    this.isActive = false
    this.soundSystem?.playUISfx('menuClose')

    // -- Restore world object visibility --
    this.scene.traverse((object) => {
      const saved = this.savedVisibility.get(object.uuid)
      if (saved !== undefined) object.visible = saved
    })
    this.savedVisibility.clear()

    // -- Restore background --
    this.scene.background = this.savedBackground
    this.savedBackground = null
    this.setOceanVisible?.(true)

    // -- Remove showcase lighting --
    if (this.menuAmbient) {
      this.scene.remove(this.menuAmbient)
      this.menuAmbient.dispose()
      this.menuAmbient = null
    }
    // -- Return to gameplay camera --
    this.cameraManager.exitMenuMode()

    // -- Remove stat panels --
    this.hidePanels()

    console.log('📋 Menu Event closed')
  }

  /** Toggle open / closed. */
  public toggle(stats?: Partial<PlayerMenuStats>): void {
    if (this.isPaused()) return
    if (this.isActive) {
      this.close()
    } else {
      this.open(stats)
    }
  }

  /**
   * Called every frame by the game loop.
   * deltaTime is 0 when the game is paused (the loop returns early before
   * calling update), so the playtime clock automatically freezes on pause.
   */
  public update(deltaTime: number): void {
    this.gameTimeMs += deltaTime * 1000
    if (this.isActive && this.wide) this.syncStage()

    // Update the DOM timer at most once per second to keep things cheap.
    if (this.timerEl) {
      const currentSec = Math.floor(this.gameTimeMs / 1000)
      if (currentSec !== this.lastDisplayedSec) {
        this.lastDisplayedSec = currentSec
        this.timerEl.textContent = this.formatPlaytime()
      }
    }
  }

  public dispose(): void {
    if (this.isActive) this.close()
  }

  // ============================================================================
  // DEFAULT CARD REGISTRY
  // ============================================================================

  private initDefaultCards(): void {
    this.cards = [
      {
        id: 'vitals',
        title: 'VITALS',
        build: (s) => [
          this.statRow('♥', 'HP',  `${s.hp} / ${s.maxHp}`, s.hp / s.maxHp),
          this.statRow('◈', 'MP',  `${s.mp} / ${s.maxMp}`, s.mp / s.maxMp),
          this.statRow('★', 'LVL', `${s.level}`),
          this.statRow('◆', 'EXP', `${s.exp} / ${s.maxExp}`, s.exp / s.maxExp),
        ].join(''),
      },
      {
        id: 'combat',
        title: 'COMBAT',
        build: (s) => [
          this.statRow('⚔', 'ATK', `${s.attack}`),
          this.statRow('⬡', 'DEF', `${s.defense}`),
          this.statRow('➤', 'SPD', `${s.speed}`),
          this.statRow('✦', 'LCK', `${s.luck}`),
        ].join(''),
      },
      {
        id: 'battle-actions',
        title: 'ACTIONS',
        build: () => this.buildBattleActionsCard(),
        onMount: (cardEl) => { this.actionsCardEl = cardEl; this.mountBattleActionsCard(cardEl) },
        onNavigate: (dir) => this.navigateBattleActionsCard(dir),
        onConfirm: () => this.confirmBattleActionsCard(),
      },
    ]
  }

  // ACTIONS card cursor: W/S highlights a row; confirm grabs it, W/S then moves it, confirm drops it.
  private actionsCardEl: HTMLDivElement | null = null
  private actionsCursor = 0
  private actionsGrabbed = false

  private navigateBattleActionsCard(dir: number): boolean {
    const order = getBattleActionOrder()
    if (order.length === 0) return false
    if (this.actionsGrabbed) {
      const next = this.actionsCursor + dir
      if (next >= 0 && next < order.length) {
        moveBattleAction(order[this.actionsCursor], dir > 0 ? 1 : -1)
        this.actionsCursor = next
      }
    } else {
      // Last slot is the RESET ORDER button.
      const slots = order.length + 1
      this.actionsCursor = (this.actionsCursor + dir + slots) % slots
    }
    this.rerenderBattleActionsCard()
    return true
  }

  private confirmBattleActionsCard(): boolean {
    const order = getBattleActionOrder()
    if (this.actionsCursor >= order.length) {
      resetBattleActionOrder()
      this.actionsGrabbed = false
    } else {
      this.actionsGrabbed = !this.actionsGrabbed
    }
    this.rerenderBattleActionsCard()
    return true
  }

  private rerenderBattleActionsCard(): void {
    if (!this.actionsCardEl) return
    this.actionsCardEl.innerHTML = this.buildBattleActionsCard()
    this.mountBattleActionsCard(this.actionsCardEl)
  }

  /** Battle action bar order editor — read/write via BattleActionConfig, read by BattleSystem at battle start. */
  private buildBattleActionsCard(): string {
    const order = getBattleActionOrder()
    if (this.actionsCursor > order.length) this.actionsCursor = 0
    const rows = order.map((id, i) => {
      const def = BATTLE_ACTION_DEFS[id]
      const upDisabled = i === 0
      const downDisabled = i === order.length - 1
      const sel = i === this.actionsCursor
      const rowBg = sel ? (this.actionsGrabbed ? 'rgba(255,216,102,0.28)' : 'rgba(255,216,102,0.12)') : 'transparent'
      return (
        `<div data-action-row="${i}" data-selected="${sel ? 1 : 0}" style="cursor:pointer;display:flex;align-items:center;gap:10px;padding:6px 4px;border-radius:6px;background:${rowBg};border-bottom:1px solid rgba(255,255,255,0.08);">` +
          `<div style="width:32px;height:32px;flex-shrink:0;border:1px solid #ffd866;border-radius:6px;` +
            `display:flex;align-items:center;justify-content:center;font-size:15px;color:#ffd866;">${def.icon}</div>` +
          '<div style="flex:1;min-width:0;">' +
            `<div style="font-size:13px;font-weight:bold;letter-spacing:1px;color:#eee;">${def.acronym}</div>` +
            `<div style="font-size:10px;color:#888;">${sel && this.actionsGrabbed ? 'moving — ▲▼ then select to drop' : def.fullLabel}</div>` +
          '</div>' +
          `<button data-move-id="${id}" data-move-dir="-1" ${upDisabled ? 'disabled' : ''} style="background:none;` +
            `border:1px solid ${upDisabled ? '#444' : '#555'};color:${upDisabled ? '#444' : '#ffd866'};` +
            `border-radius:4px;width:44px;height:44px;font-size:13px;touch-action:manipulation;` +
            `cursor:${upDisabled ? 'default' : 'pointer'};">▲</button>` +
          `<button data-move-id="${id}" data-move-dir="1" ${downDisabled ? 'disabled' : ''} style="background:none;` +
            `border:1px solid ${downDisabled ? '#444' : '#555'};color:${downDisabled ? '#444' : '#ffd866'};` +
            `border-radius:4px;width:44px;height:44px;font-size:13px;touch-action:manipulation;` +
            `cursor:${downDisabled ? 'default' : 'pointer'};">▼</button>` +
        '</div>'
      )
    }).join('')

    const resetSel = this.actionsCursor === order.length
    return (
      '<div style="font-size:11px;color:#888;letter-spacing:1px;margin-bottom:4px;">Battle bar order (top = leftmost)</div>' +
      rows +
      `<button data-reset-order data-selected="${resetSel ? 1 : 0}" style="margin-top:10px;min-height:44px;background:${resetSel ? 'rgba(255,216,102,0.18)' : 'none'};border:1px solid #ffd866;color:#ffd866;` +
        'border-radius:6px;padding:8px;font-size:12px;letter-spacing:1px;cursor:pointer;touch-action:manipulation;">RESET ORDER</button>'
    )
  }

  private mountBattleActionsCard(cardEl: HTMLDivElement): void {
    const rerender = () => {
      cardEl.innerHTML = this.buildBattleActionsCard()
      this.mountBattleActionsCard(cardEl)
    }
    cardEl.querySelectorAll<HTMLButtonElement>('[data-move-id]').forEach((btn) => {
      if (btn.disabled) return
      bindMenuTap(btn, () => {
        const id = btn.dataset.moveId as BattleActionId
        const dir = btn.dataset.moveDir === '-1' ? -1 : 1
        moveBattleAction(id, dir)
        this.actionsGrabbed = false
        this.actionsCursor = Math.max(0, getBattleActionOrder().indexOf(id))
        this.soundSystem?.playUISfx('click')
        rerender()
      })
    })
    // Tap a row to highlight it (tap again to grab / drop, same as confirm).
    cardEl.querySelectorAll<HTMLElement>('[data-action-row]').forEach((row) => {
      bindMenuTap(row, (ev) => {
        if ((ev.target as HTMLElement).closest('[data-move-id]')) return
        const i = Number(row.dataset.actionRow)
        if (i === this.actionsCursor) this.confirmBattleActionsCard()
        else { this.actionsCursor = i; this.actionsGrabbed = false; rerender() }
        this.soundSystem?.playUISfx('click')
      })
    })
    const reset = cardEl.querySelector<HTMLButtonElement>('[data-reset-order]')
    if (reset) {
      bindMenuTap(reset, () => {
        resetBattleActionOrder()
        this.actionsGrabbed = false
        this.soundSystem?.playUISfx('confirm')
        rerender()
      })
    }
  }

  // ============================================================================
  // CARD CAROUSEL DOM
  // ============================================================================

  private showPanels(): void {
    if (this.panelRoot) this.hidePanels()

    const s = this.resolveStats()
    this.currentCardIndex = 0
    this.cardEls = []
    this.wide = this.isWideViewport()
    this.watchWideQuery()

    // ── Root overlay ────────────────────────────────────────────────────────
    // Full-screen, pointer-events disabled by default so Three.js canvas
    // still receives clicks in the lower zone where the avatar is visible.
    const root = document.createElement('div')
    root.id = 'menu-event-overlay'
    root.style.cssText =
      'position:fixed;inset:0;z-index:12100;pointer-events:none;' +
      'font-family:"Courier New",monospace;color:#eee;user-select:none;' +
      'opacity:0;transition:opacity 0.3s ease;'

    // ── Player name — top center, small and unobtrusive ────────────────────
    const nameTag = document.createElement('div')
    nameTag.style.cssText =
      'position:absolute;top:20px;left:0;right:0;text-align:center;' +
      'color:#ffd866;font-size:16px;font-weight:bold;' +
      'text-transform:uppercase;letter-spacing:2px;'
    nameTag.textContent = s.name
    root.appendChild(nameTag)

    if (this.wide) {
      this.buildWidePanels(root, s)
    } else {
    // ── Top card panel — mirrors Dialogue box layout, flipped to the top ────
    // Sits at the top of the viewport, below the name tag; player avatar is visible below it.
    // pointer-events:auto re-enabled here so nav buttons and swipe work.
    const cardPanel = document.createElement('div')
    cardPanel.style.cssText =
      'position:absolute;top:56px;left:50%;transform:translateX(-50%);' +
      'width:min(420px,calc(100vw - 24px));pointer-events:auto;' +
      'background:linear-gradient(to bottom,rgba(0,0,0,0.90),rgba(0,0,0,0.60) 80%,transparent);' +
      'border-radius:0 0 14px 14px;' +
      'padding-top:env(safe-area-inset-top,0px);'

    // ── Card header: ◀  TITLE  N/N  ▶ ─────────────────────────────────────
    const header = document.createElement('div')
    header.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;' +
      'padding:18px 28px 10px;'

    const mkNavBtn = (label: string, delta: number): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.textContent = label
      btn.style.cssText =
        'background:none;border:none;color:#ffd866;font-size:24px;cursor:pointer;' +
        'font-family:"Courier New",monospace;padding:10px 24px;' +
        'touch-action:manipulation;-webkit-tap-highlight-color:transparent;' +
        'min-width:56px;min-height:44px;display:flex;align-items:center;justify-content:center;'
      btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation()
        this.navigateCard(delta)
      })
      return btn
    }

    this.cardTitleEl = document.createElement('span')
    this.cardTitleEl.style.cssText =
      'color:#ffd866;font-size:15px;font-weight:bold;letter-spacing:2px;' +
      'text-transform:uppercase;flex:1;text-align:center;'

    header.appendChild(mkNavBtn('◀', -1))
    header.appendChild(this.cardTitleEl)
    header.appendChild(mkNavBtn('▶', +1))
    cardPanel.appendChild(header)

    // ── Card track (overflow-clipped viewport containing all cards) ─────────
    const clip = document.createElement('div')
    clip.style.cssText = 'overflow:hidden;'

    this.cardTrack = document.createElement('div')
    this.cardTrack.style.cssText =
      'display:flex;transition:transform 0.28s cubic-bezier(0.4,0,0.2,1);'

    for (const card of this.cards) {
      const cardEl = document.createElement('div')
      // min-width:100% makes each card exactly the panel width → one visible at a time
      // Each card scrolls vertically inside the space left under the header
      // (dots + playtime stay visible below it).
      cardEl.style.cssText =
        'min-width:100%;box-sizing:border-box;position:relative;' +
        'padding:4px 32px 12px;display:flex;flex-direction:column;gap:10px;' +
        'max-height:calc(100vh - 205px - env(safe-area-inset-top,0px));' +
        'max-height:calc(100dvh - 205px - env(safe-area-inset-top,0px));' +
        'overflow-y:auto;overflow-x:hidden;-webkit-overflow-scrolling:touch;' +
        'overscroll-behavior:contain;touch-action:pan-y;'
      cardEl.innerHTML = card.build(s)
      this.cardTrack.appendChild(cardEl)
      card.onMount?.(cardEl, s)
      this.cardEls.push(cardEl)
    }

    clip.appendChild(this.cardTrack)
    cardPanel.appendChild(clip)

    // ── Dot indicators ──────────────────────────────────────────────────────
    this.dotsEl = document.createElement('div')
    this.dotsEl.style.cssText =
      'display:flex;justify-content:center;gap:10px;padding:10px 0 6px;'
    cardPanel.appendChild(this.dotsEl)

    // ── Playtime counter ────────────────────────────────────────────────────
    this.timerEl = document.createElement('div')
    this.timerEl.style.cssText =
      'text-align:center;color:#b9d0d8;font-size:14px;letter-spacing:2px;' +
      'padding:4px 0 20px;font-variant-numeric:tabular-nums;'
    this.timerEl.textContent = this.formatPlaytime()
    cardPanel.appendChild(this.timerEl)
    // Timer is updated each frame via update(deltaTime) — no setInterval needed.

    root.appendChild(cardPanel)

    // ── Touch swipe ─────────────────────────────────────────────────────────
    let touchStartY = 0
    cardPanel.addEventListener('touchstart', (e) => {
      this.touchStartX = e.changedTouches[0].clientX
      touchStartY = e.changedTouches[0].clientY
    }, { passive: true })
    cardPanel.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - this.touchStartX
      const dy = e.changedTouches[0].clientY - touchStartY
      // Mostly-horizontal swipes change card; vertical drags scroll the card.
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) this.navigateCard(dx < 0 ? +1 : -1)
    }, { passive: true })
    }

    // ── Keyboard (active only while menu is open). Closing is I via main. ──
    this.boundMenuKeyDown = (e: KeyboardEvent) => {
      if (this.isPaused()) return
      const k = e.code
      if (k === 'ArrowLeft' || k === 'KeyA') { e.preventDefault(); this.handleCardNavigate(-1) }
      else if (k === 'ArrowRight' || k === 'KeyD') { e.preventDefault(); this.handleCardNavigate(+1) }
      else if (k === 'ArrowUp' || k === 'KeyW') { e.preventDefault(); this.handleRowNavigate(-1) }
      else if (k === 'ArrowDown' || k === 'KeyS') { e.preventDefault(); this.handleRowNavigate(+1) }
      else if (k === 'KeyK' && !e.repeat) { e.preventDefault(); this.handleConfirm() }
    }
    document.addEventListener('keydown', this.boundMenuKeyDown)

    document.body.appendChild(root)
    this.panelRoot = root

    this.applyCardState()

    requestAnimationFrame(() => {
      if (this.panelRoot) this.panelRoot.style.opacity = '1'
    })
  }

  private hidePanels(): void {
    this.stageTurntable?.dispose()
    this.stageTurntable = null
    this.stageCanvas = null
    this.stageKey = null
    this.cardEls = []
    if (this.wideQuery && this.onWideQueryChange) this.wideQuery.removeEventListener('change', this.onWideQueryChange)
    this.wideQuery = null
    this.onWideQueryChange = null
    if (this.boundMenuKeyDown) {
      document.removeEventListener('keydown', this.boundMenuKeyDown)
      this.boundMenuKeyDown = null
    }
    this.timerEl = null
    if (!this.panelRoot) return
    const root = this.panelRoot
    this.panelRoot = null
    this.cardTrack = null
    this.cardTitleEl = null
    this.dotsEl = null
    root.style.opacity = '0'
    setTimeout(() => { if (root.parentNode) root.remove() }, 380)
  }

  // ============================================================================
  // CARD NAVIGATION
  // ============================================================================

  /** Step through cards by delta (+1 = next, -1 = prev), wrapping around. */
  private navigateCard(delta: number): void {
    const n = this.cards.length
    if (n === 0 || this.isPaused()) return
    this.currentCardIndex = ((this.currentCardIndex + delta) % n + n) % n
    this.soundSystem?.playUISfx('click')
    this.applyCardState()
  }

  /** Sync track position, title label, and dot indicators to currentCardIndex. */
  private applyCardState(): void {
    if (this.wide) { this.applyWideCardState(); return }
    if (!this.cardTrack || !this.cardTitleEl || !this.dotsEl) return
    const i = this.currentCardIndex
    const n = this.cards.length

    this.cardTrack.style.transform = `translateX(${-i * 100}%)`
    this.cardTitleEl.textContent = `${this.cards[i].title}  ${i + 1} / ${n}`

    this.dotsEl.innerHTML = ''
    for (let j = 0; j < n; j++) {
      const dot = document.createElement('span')
      dot.style.cssText =
        `font-size:11px;color:${j === i ? '#ffd866' : 'rgba(255,255,255,0.22)'};` +
        'transition:color 0.2s;line-height:1;'
      dot.textContent = '●'
      this.dotsEl.appendChild(dot)
    }
  }

  // ============================================================================
  // WIDE LAYOUT (laptop / monitor)
  //
  //   ┌──────────── name · playtime ────────────┐
  //   │ card │                          │ card  │
  //   │ card │   centre stage: the      │ card  │
  //   │ card │   highlighted character  │ card  │
  //   │ card │                          │       │
  //   └─────────────────────────────────────────┘
  //
  // Every card is on screen at once, split evenly into two side columns; the
  // focused card (◀▶, or a click) grows and is outlined. The stage always shows
  // the highlighted character: the member viewed on the PARTY card while it is
  // focused, otherwise the leader. Phones / tablets keep the carousel.
  // ============================================================================

  private static readonly WIDE_QUERY = '(min-width: 1024px) and (min-height: 600px) and (orientation: landscape) and (pointer: fine)'

  private isWideViewport(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      window.matchMedia(MenuSystem.WIDE_QUERY).matches
  }

  /** Rebuild the panels when the window crosses the wide / narrow boundary while open. */
  private watchWideQuery(): void {
    if (this.wideQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    this.wideQuery = window.matchMedia(MenuSystem.WIDE_QUERY)
    this.onWideQueryChange = () => {
      if (!this.isActive || this.isWideViewport() === this.wide) return
      const keep = this.currentCardIndex
      const old = this.panelRoot
      this.panelRoot = null
      old?.remove()
      this.hidePanels()
      this.showPanels()
      this.currentCardIndex = Math.min(keep, this.cards.length - 1)
      this.applyCardState()
    }
    this.wideQuery.addEventListener('change', this.onWideQueryChange)
  }

  private buildWidePanels(root: HTMLDivElement, s: PlayerMenuStats): void {
    root.setAttribute('data-menu-wide', '')
    root.style.pointerEvents = 'auto'
    root.style.background =
      'radial-gradient(ellipse at 50% 60%, rgba(24,27,40,0.985), rgba(0,0,0,0.99) 70%)'

    // Text scales with the screen (cards author their sizes in px)
    const zoom = Math.min(1.45, Math.max(1, window.innerWidth / 1280))

    // Playtime, top right (the name tag is already top centre)
    this.timerEl = document.createElement('div')
    this.timerEl.style.cssText =
      'position:absolute;top:20px;right:32px;color:#b9d0d8;font-size:15px;letter-spacing:2px;' +
      'font-variant-numeric:tabular-nums;'
    this.timerEl.textContent = this.formatPlaytime()
    root.appendChild(this.timerEl)

    const grid = document.createElement('div')
    grid.style.cssText =
      'position:absolute;top:56px;bottom:24px;left:24px;right:24px;display:grid;' +
      'grid-template-columns:minmax(0,1fr) minmax(280px,0.8fr) minmax(0,1fr);gap:20px;'
    root.appendChild(grid)

    const half = Math.ceil(this.cards.length / 2)
    const columns = [document.createElement('div'), document.createElement('div')]
    for (const col of columns) {
      col.style.cssText = 'display:flex;flex-direction:column;gap:14px;min-height:0;'
    }

    // Centre stage
    const stage = document.createElement('div')
    stage.style.cssText =
      'position:relative;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;min-height:0;'
    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:grab;'
    stage.appendChild(canvas)
    const stageHint = document.createElement('div')
    stageHint.style.cssText = 'position:absolute;bottom:6px;left:0;right:0;text-align:center;font-size:11px;color:#777;letter-spacing:1px;'
    stageHint.textContent = '⟲ drag · Q / E'
    stage.appendChild(stageHint)
    this.stageCanvas = canvas

    grid.appendChild(columns[0])
    grid.appendChild(stage)
    grid.appendChild(columns[1])

    this.cards.forEach((card, i) => {
      const panel = document.createElement('div')
      panel.dataset.cardIndex = String(i)
      panel.style.cssText =
        'flex:1 1 0;min-height:0;display:flex;flex-direction:column;border-radius:12px;' +
        'background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.10);' +
        'transition:flex-grow 0.25s ease,border-color 0.2s,box-shadow 0.2s;overflow:hidden;'
      const title = document.createElement('div')
      title.style.cssText =
        'flex:0 0 auto;padding:10px 18px 6px;color:#ffd866;font-size:13px;font-weight:bold;letter-spacing:2px;'
      title.textContent = card.title
      const body = document.createElement('div')
      body.style.cssText =
        `flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:2px 18px 14px;` +
        `display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain;zoom:${zoom};`
      body.innerHTML = card.build(s)
      panel.appendChild(title)
      panel.appendChild(body)
      // A click anywhere on a card focuses it (its own rows still handle the tap)
      panel.addEventListener('pointerdown', () => {
        if (this.currentCardIndex === i) return
        this.currentCardIndex = i
        this.soundSystem?.playUISfx('click')
        this.applyCardState()
      })
      columns[i < half ? 0 : 1].appendChild(panel)
      card.onMount?.(body, s)
      this.cardEls.push(body)
    })

    // Stage turntable after the cards mounted (the PARTY card skips its own in wide mode)
    if (this.stageModelSource) {
      const subject = this.stageSubject()
      this.stageTurntable = new PartyTurntable(canvas, this.stageModelSource, subject.look, subject.color, true)
      this.stageKey = subject.key
    }
  }

  /** Who the stage should show right now. */
  private stageSubject(): { key: string; look: string | null; color: string } {
    for (let i = 0; i < this.cards.length; i++) {
      const sub = this.cards[i].stageSubject?.(i === this.currentCardIndex)
      if (sub) return sub
    }
    return { key: 'player', look: null, color: '#ffd866' }
  }

  /** Swap the stage model when the highlighted character changes (polled each frame). */
  private syncStage(): void {
    if (!this.stageTurntable) return
    const sub = this.stageSubject()
    if (sub.key === this.stageKey) return
    this.stageKey = sub.key
    this.stageTurntable.setLook(sub.look, sub.color)
  }

  private applyWideCardState(): void {
    this.cardEls.forEach((body, i) => {
      const panel = body.parentElement as HTMLDivElement | null
      if (!panel) return
      const focused = i === this.currentCardIndex
      panel.style.flexGrow = focused ? '2.2' : '1'
      panel.style.borderColor = focused ? 'rgba(255,216,102,0.75)' : 'rgba(255,255,255,0.10)'
      panel.style.boxShadow = focused ? '0 0 18px rgba(255,216,102,0.18)' : 'none'
    })
    this.syncStage()
  }

  // ============================================================================
  // STAT ROW HELPER (used by default cards and any externally-built card)
  // ============================================================================

  /**
   * Single stat row: icon · label · value, with an optional progress bar.
   * Font sizes match Dialogue system: value at 18 px bold, label at 15 px.
   */
  private statRow(icon: string, label: string, value: string, barRatio?: number): string {
    const pct = barRatio !== undefined
      ? Math.round(Math.max(0, Math.min(1, barRatio)) * 100) : -1

    const barHtml = pct >= 0
      ? `<div style="height:3px;background:rgba(255,255,255,0.12);border-radius:2px;overflow:hidden;margin-top:5px;">` +
        `<div style="height:100%;width:${pct}%;background:#7CFC98;border-radius:2px;"></div></div>`
      : ''

    return (
      `<div style="display:flex;flex-direction:column;">` +
        `<div style="display:flex;align-items:baseline;gap:8px;">` +
          `<span style="color:#ffd866;font-size:13px;min-width:16px;text-align:center;">${icon}</span>` +
          `<span style="font-size:15px;letter-spacing:1px;flex:1;color:#eee;">${label}</span>` +
          `<span style="font-size:18px;font-weight:bold;color:#eefcff;letter-spacing:1px;">${value}</span>` +
        `</div>` +
        barHtml +
      `</div>`
    )
  }

  private formatPlaytime(): string {
    const totalSec = Math.floor(this.gameTimeMs / 1000)
    const h = Math.floor(totalSec / 3600)
    const m = Math.floor((totalSec % 3600) / 60)
    const s = totalSec % 60
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(h)}:${pad(m)}:${pad(s)}`
  }

  private resolveStats(): PlayerMenuStats {
    return {
      hp:     this.stats.hp     ?? 30,
      maxHp:  this.stats.maxHp  ?? 30,
      mp:     this.stats.mp     ?? 15,
      maxMp:  this.stats.maxMp  ?? 15,
      level:  this.stats.level  ?? 1,
      exp:    this.stats.exp    ?? 0,
      maxExp: this.stats.maxExp ?? 100,
      attack: this.stats.attack  ?? 12,
      defense:this.stats.defense ?? 8,
      speed:  this.stats.speed   ?? 14,
      luck:   this.stats.luck    ?? 10,
      name:   this.stats.name   ?? 'Player',
    }
  }
}
