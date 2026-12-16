/**
 * FieldTargetMode — aim a field ability before casting it.
 *
 * Picking an ability in the field ring (J › ABL) no longer casts at the nearest
 * thing: target mode highlights everything that ability can act on (spawned
 * interactables, the level's dead trees, open water…) and the player chooses.
 *
 *   Every valid target glows in the element colour (FieldHighlighter); the
 *   locked one glows brighter with a label. Turning the camera (mouse look,
 *   right stick, touch drag) snap-locks the target nearest the aim line.
 *
 *   Q / E, gamepad LB / RB, wheel   — snap the lock to the previous / next target
 *                                    (the camera sweeps to frame it)
 *   A / D, ◀ ▶, stick, mouse move  — move the cursor (candidates · CAST · Back)
 *   K / gamepad A / left click     — select / unselect the highlighted target
 *                                    (with one target allowed it casts at once;
 *                                    on CAST it casts on every selected target)
 *   L / gamepad B / right click / Esc — back out (nothing spent)
 *
 * Several targets can be selected when the caster has the EP: the cost is paid
 * per target (AbilitySystem.fieldMaxTargets). See docs/ABILITY_SYSTEM.md.
 */
import * as THREE from 'three'
import type { AbilitySystem } from './AbilitySystem'
import type { AbilityRuntime } from './AbilityRuntime'
import type { FieldInteractableSystem, Interactable } from './FieldInteractables'
import type { EnvironmentActables } from './EnvironmentActables'
import type { PlayerController } from '../PlayerController'
import type { VFXSystem, VFXHandle } from '../vfx/VFXSystem'
import { ELEMENT_VFX_COLORS } from '../vfx/AbilityVFXTable'
import { FieldHighlighter } from './FieldHighlighter'

/** Camera hooks for the lock (CameraManager). */
export interface FieldAimCamera {
  getYaw(): number
  aimAt(target: THREE.Vector3): void
  isSweeping(): boolean
}

type Marker = VFXHandle & { moveTo(p: THREE.Vector3, seconds?: number): void }

export interface FieldTargetModeDeps {
  abilities: AbilitySystem
  runtime: AbilityRuntime
  field: FieldInteractableSystem
  env: EnvironmentActables | null
  player: PlayerController
  vfx: VFXSystem | null
  camera: () => THREE.Camera
  canvas: HTMLElement
  playSfx?: (name: 'hover' | 'confirm' | 'menuClose' | 'dud' | 'menuOpen') => void
  /** Back from target mode: reopen the abilities ring. */
  onBack?: () => void
  /** Third-person orbit, for the snap-lock (optional). */
  aim?: FieldAimCamera
}

export class FieldTargetMode {
  private active = false
  private abilityId = ''
  private candidates: Interactable[] = []
  private selected = new Set<Interactable>()
  private cursor = 0
  private maxTargets = 1
  private cursorMarker: Marker | null = null
  private selectMarkers = new Map<Interactable, Marker>()
  private panel: HTMLDivElement | null = null
  /** A touch tap also fires a compatibility click: ignore clicks right after a touch. */
  private lastTouchAt = 0
  private readonly onKey = (e: KeyboardEvent) => this.handleKey(e)
  private readonly onMouseMove = (e: MouseEvent) => this.handleMouseMove(e)
  private readonly onWheel = (e: WheelEvent) => this.handleWheel(e)
  private highlighter: FieldHighlighter | null = null
  private lastAimYaw = NaN
  private lastWheelAt = 0

  constructor(private readonly deps: FieldTargetModeDeps) {}

  isActive(): boolean {
    return this.active
  }

  /**
   * Enter target mode for a field ability. Returns false when the ability does
   * not aim at things (self / area / NPC verbs) or nothing is in reach — the
   * caller then casts it the old way (which shows the usual message).
   */
  begin(abilityId: string): boolean {
    if (this.active) this.end()
    const { abilities, env, player } = this.deps
    const def = abilities.getDefinition(abilityId)
    if (!def?.field || def.field.target !== 'interactable') return false
    if (abilities.checkUsable(abilityId, 'field')) return false

    if (env?.reactsToWater(abilityId)) {
      env.prepareWaterSpots(player.getPosition(), this.facing(), def.field.range)
    }
    this.candidates = abilities.fieldCandidates(abilityId)
    if (!this.candidates.length) {
      env?.cleanupWaterSpots()
      return false
    }

    this.active = true
    this.abilityId = abilityId
    this.selected.clear()
    this.cursor = 0
    this.maxTargets = abilities.fieldMaxTargets(abilityId)
    player.setCastLock(true)
    window.addEventListener('keydown', this.onKey, true)
    window.addEventListener('wheel', this.onWheel, { passive: false })
    this.deps.canvas.addEventListener('mousemove', this.onMouseMove)
    this.highlighter = new FieldHighlighter(
      this.candidates,
      inst => this.meshesOf(inst),
      this.colors(),
      this.deps.vfx,
      inst => this.deps.field.labelOf(inst),
    )
    this.buildPanel()
    this.refresh()
    this.deps.aim?.aimAt(this.candidates[0].root.position)
    this.lastAimYaw = NaN
    this.deps.playSfx?.('menuOpen')
    return true
  }

  /** Leave target mode; `cast` fires the ability on the selection first. */
  end(cast = false): void {
    if (!this.active) return
    const id = this.abilityId
    const targets = this.selected.size ? [...this.selected] : [this.candidates[this.cursor]].filter(Boolean)
    this.active = false
    window.removeEventListener('keydown', this.onKey, true)
    window.removeEventListener('wheel', this.onWheel)
    this.deps.canvas.removeEventListener('mousemove', this.onMouseMove)
    this.highlighter?.dispose()
    this.highlighter = null
    this.cursorMarker?.stop()
    this.cursorMarker = null
    for (const m of this.selectMarkers.values()) m.stop()
    this.selectMarkers.clear()
    this.panel?.remove()
    this.panel = null
    this.deps.player.setCastLock(false)
    if (cast && targets.length) {
      const res = this.deps.runtime.castFieldOn(id, targets.slice(0, this.maxTargets))
      this.deps.playSfx?.(res.ok ? 'confirm' : 'dud')
    }
    // Unfrozen water spots are only aim points
    this.deps.env?.cleanupWaterSpots()
    this.candidates = []
    this.selected.clear()
  }

  // ── Input ────────────────────────────────────────────────────────────────

  /** ◀ ▶ (keys, D-pad, stick): move the cursor over candidates, CAST and Back. */
  navigate(dir: number): void {
    if (!this.active) return
    const n = this.slotCount()
    this.cursor = (this.cursor + (dir > 0 ? 1 : -1) + n) % n
    this.deps.playSfx?.('hover')
    this.refresh()
    this.frameCursor()
  }

  /** Q / E, LB / RB, wheel: snap the lock to the previous / next target; the camera follows. */
  cycleLock(dir: number): void {
    if (!this.active || !this.candidates.length) return
    const n = this.candidates.length
    const from = this.cursor < n ? this.cursor : (dir > 0 ? -1 : 0)
    this.cursor = (from + (dir > 0 ? 1 : -1) + n) % n
    this.deps.playSfx?.('hover')
    this.refresh()
    this.frameCursor()
  }

  /** Per frame: camera-driven snap-lock, glow pulse, lock bracket. */
  update(dt: number): void {
    if (!this.active || !this.highlighter) return
    const aim = this.deps.aim
    if (aim && !aim.isSweeping()) {
      const yaw = aim.getYaw()
      // Only when the player turned the camera (so CAST / Back stay reachable)
      if (Number.isFinite(this.lastAimYaw) && Math.abs(yaw - this.lastAimYaw) > 1e-3) {
        const pick = this.highlighter.pickByAim(this.deps.player.getPosition(), yaw, this.candidates)
        const i = pick ? this.candidates.indexOf(pick) : -1
        if (i >= 0 && i !== this.cursor) {
          this.cursor = i
          this.deps.playSfx?.('hover')
          this.refresh()
        }
      }
      this.lastAimYaw = yaw
    } else {
      this.lastAimYaw = NaN
    }
    this.highlighter.update(dt, this.deps.camera(), this.deps.canvas, this.deps.player.getPosition())
  }

  private frameCursor(): void {
    const cur = this.candidates[this.cursor]
    if (cur) this.deps.aim?.aimAt(cur.root.position)
  }

  private meshesOf(inst: Interactable): THREE.Mesh[] {
    const env = this.deps.env?.meshesOf(inst.id)
    if (env) return env
    const out: THREE.Mesh[] = []
    inst.visual?.traverse(o => {
      const m = o as THREE.Mesh
      if (m.isMesh && !(m as THREE.SkinnedMesh).isSkinnedMesh) out.push(m)
    })
    return out
  }

  private handleWheel(e: WheelEvent): void {
    if (!this.active || Math.abs(e.deltaY) < 1) return
    e.preventDefault()
    const now = performance.now()
    if (now - this.lastWheelAt < 160) return
    this.lastWheelAt = now
    this.cycleLock(e.deltaY > 0 ? 1 : -1)
  }

  /** K / A / left click on the highlighted slot. */
  confirm(): void {
    if (!this.active) return
    const n = this.candidates.length
    if (this.cursor === n) { this.end(true); return }          // CAST
    if (this.cursor === n + 1) { this.back(); return }          // Back
    const c = this.candidates[this.cursor]
    if (!c) return
    if (this.maxTargets <= 1) { this.selected.clear(); this.selected.add(c); this.end(true); return }
    if (this.selected.has(c)) this.selected.delete(c)
    else if (this.selected.size < this.maxTargets) this.selected.add(c)
    else { this.deps.playSfx?.('dud'); return }
    this.deps.playSfx?.('confirm')
    // Full selection: jump to CAST so one more confirm fires it
    if (this.selected.size >= this.maxTargets) this.cursor = n
    this.refresh()
  }

  /** L / B / right click / Esc. */
  back(): void {
    if (!this.active) return
    this.deps.playSfx?.('menuClose')
    this.end(false)
    this.deps.onBack?.()
  }

  private handleKey(e: KeyboardEvent): void {
    if (!this.active) return
    const code = e.code
    let handled = true
    if (code === 'KeyA' || code === 'ArrowLeft' || code === 'KeyW' || code === 'ArrowUp') this.navigate(-1)
    else if (code === 'KeyD' || code === 'ArrowRight' || code === 'KeyS' || code === 'ArrowDown') this.navigate(1)
    else if ((code === 'KeyK' || code === 'Enter' || code === 'Space') && !e.repeat) this.confirm()
    else if ((code === 'KeyL' || code === 'Escape' || code === 'Backspace' || code === 'KeyJ' || code === 'KeyX') && !e.repeat) this.back()
    else if (code === 'KeyQ' || code === 'KeyE') { if (!e.repeat) this.cycleLock(code === 'KeyE' ? 1 : -1) }
    // Leader swap (O / U) and the Deep Menu (I / Z) wait until aiming is over
    else if (code === 'KeyO' || code === 'KeyU' || code === 'KeyI' || code === 'KeyZ') { /* swallowed */ }
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }

  /** Mouse: the candidate nearest the pointer (within 90 px) takes the cursor. */
  private handleMouseMove(e: MouseEvent): void {
    if (!this.active || document.pointerLockElement) return
    const rect = this.deps.canvas.getBoundingClientRect()
    const cam = this.deps.camera()
    let best = -1
    let bestD = 90
    const v = new THREE.Vector3()
    this.candidates.forEach((c, i) => {
      v.copy(c.root.position)
      v.y += 0.8
      v.project(cam)
      if (v.z > 1) return
      const sx = rect.left + (v.x * 0.5 + 0.5) * rect.width
      const sy = rect.top + (-v.y * 0.5 + 0.5) * rect.height
      const d = Math.hypot(sx - e.clientX, sy - e.clientY)
      if (d < bestD) { bestD = d; best = i }
    })
    if (best >= 0 && best !== this.cursor) {
      this.cursor = best
      this.refresh()
    }
  }

  // ── Presentation ─────────────────────────────────────────────────────────

  private slotCount(): number {
    return this.candidates.length + 2
  }

  private facing(): THREE.Vector3 {
    const yaw = this.deps.player.getMesh()?.rotation.y ?? 0
    return new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))
  }

  private colors() {
    const def = this.deps.abilities.getDefinition(this.abilityId)
    return ELEMENT_VFX_COLORS[def?.element ?? 'neutral']
  }

  private refresh(): void {
    const vfx = this.deps.vfx
    const cur = this.candidates[this.cursor]
    if (vfx) {
      if (cur) {
        if (!this.cursorMarker) this.cursorMarker = vfx.targetMarker(cur.root.position, { color: 0xffffff, color2: this.colors().color }, 1.4)
        else this.cursorMarker.moveTo(cur.root.position, 0.15)
      } else if (this.cursorMarker) {
        this.cursorMarker.stop()
        this.cursorMarker = null
      }
      for (const [inst, m] of this.selectMarkers) {
        if (!this.selected.has(inst)) { m.stop(); this.selectMarkers.delete(inst) }
      }
      for (const inst of this.selected) {
        if (!this.selectMarkers.has(inst)) this.selectMarkers.set(inst, vfx.targetMarker(inst.root.position, this.colors(), 1.1))
      }
    }
    if (cur) this.deps.player.faceTowards(cur.root.position)
    this.highlighter?.setLocked(cur ?? null)
    this.renderPanel()
  }

  private buildPanel(): void {
    const el = document.createElement('div')
    el.id = 'field-target-panel'
    el.style.cssText =
      'position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:12050;display:flex;flex-direction:column;' +
      'align-items:center;gap:6px;font-family:inherit;pointer-events:none;max-width:calc(100vw - 24px);'
    document.body.appendChild(el)
    this.panel = el
  }

  private renderPanel(): void {
    const el = this.panel
    if (!el) return
    const def = this.deps.abilities.getDefinition(this.abilityId)
    el.innerHTML = ''
    const title = document.createElement('div')
    const multi = this.maxTargets > 1 ? ` · ${this.selected.size}/${this.maxTargets}` : ''
    title.textContent = `${def?.icon ?? '✦'} ${def?.name ?? ''} — choose a target${multi}`
    title.style.cssText = 'color:#ffe9b0;font-size:13px;font-weight:bold;text-shadow:0 0 8px rgba(0,0,0,0.9);'
    el.appendChild(title)
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;gap:6px;'
    const player = this.deps.player.getPosition()
    const labels = this.candidates.map(c => {
      const d = Math.hypot(c.root.position.x - player.x, c.root.position.z - player.z)
      return `${this.selected.has(c) ? '✓ ' : ''}${this.deps.field.labelOf(c)} · ${d.toFixed(0)} m`
    })
    labels.push(this.selected.size ? `✦ CAST ×${this.selected.size}` : '✦ CAST')
    labels.push('↩ Back')
    labels.forEach((label, i) => {
      const chip = document.createElement('button')
      chip.type = 'button'
      const hi = i === this.cursor
      const isCast = i === this.candidates.length
      const color = hi ? '#fff1a8' : isCast ? '#ffd866' : i > this.candidates.length ? '#bbbbbb' : '#e8dcc0'
      chip.textContent = `${hi ? '▶ ' : ''}${label}`
      chip.style.cssText =
        `min-height:40px;padding:6px 12px;border-radius:8px;font-family:inherit;font-size:13px;font-weight:bold;` +
        `color:${color};border:1px solid ${color};background:${hi ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.5)'};` +
        `box-shadow:${hi ? `0 0 12px ${color}` : 'none'};pointer-events:auto;touch-action:manipulation;cursor:pointer;`
      const pick = (ev: Event) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (ev.type === 'touchend') this.lastTouchAt = performance.now()
        else if (performance.now() - this.lastTouchAt < 600) return
        this.cursor = i
        this.confirm()
      }
      chip.addEventListener('touchend', pick, { passive: false })
      chip.addEventListener('click', pick)
      // A left click on a chip must not also reach the canvas mouse handler
      chip.addEventListener('mousedown', ev => ev.stopPropagation())
      chip.addEventListener('mouseenter', () => { if (this.cursor !== i) { this.cursor = i; this.refresh() } })
      row.appendChild(chip)
    })
    el.appendChild(row)
  }
}
