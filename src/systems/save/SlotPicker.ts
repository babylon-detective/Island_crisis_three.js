/**
 * SlotPicker — the 5-slot list used by the title screen (CONTINUE) and by the
 * Keeper ("Record the journey" / "Remember the journey").
 *
 * Owns its input while open, matching docs/INPUT_CONTROL_ARCHITECTURE.md:
 *   ▲▼ / W S / D-pad / left stick — move      K / Enter / A / tap — confirm
 *   L / Esc / B — back one layer               last row "↩ Back" — opt out
 * Keyboard is captured at window level so nothing leaks into gameplay;
 * main.ts also checks isSlotPickerOpen() to neutralise gamepad / touch input.
 *
 * No game imports: safe to load before main.ts.
 */
import {
  type SaveMeta, SAVE_SLOT_COUNT, listSlotMeta, lastUsedSlot, formatPlaytime, formatSavedAt,
} from './SaveSlots'

export interface SlotPickerOptions {
  mode: 'save' | 'load'
  title?: string
  /** Slot to highlight first (defaults to the last used slot). */
  highlight?: number
  /** Ask before loading ("Return to that memory?"). Saving always asks before overwriting. */
  confirmLoad?: string
  onPick(slot: number): void
  onCancel?(): void
  playSfx?(id: 'click' | 'confirm' | 'dud'): void
}

type Layer = { kind: 'list' } | { kind: 'confirm'; slot: number; question: string }

let active: SlotPickerController | null = null

export function isSlotPickerOpen(): boolean { return active !== null }

export function openSlotPicker(opts: SlotPickerOptions): void {
  active?.close(false)
  active = new SlotPickerController(opts)
}

export function closeSlotPicker(): void {
  active?.close(true)
}

const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

class SlotPickerController {
  private root: HTMLDivElement
  private metas: Array<SaveMeta | null>
  private cursor: number
  private layer: Layer = { kind: 'list' }
  private confirmCursor = 1 // 0 = Yes, 1 = No (safe default)
  private raf = 0
  private pad: Record<string, boolean> = { up: true, down: true, a: true, b: true }
  private lastNav = 0
  private readonly onKey = (e: KeyboardEvent) => this.handleKey(e)

  constructor(private opts: SlotPickerOptions) {
    this.metas = listSlotMeta()
    const start = (opts.highlight ?? lastUsedSlot()) - 1
    this.cursor = Math.max(0, Math.min(SAVE_SLOT_COUNT, start))
    if (opts.mode === 'load' && !this.metas[this.cursor]) {
      const firstUsed = this.metas.findIndex(m => m !== null)
      this.cursor = firstUsed >= 0 ? firstUsed : SAVE_SLOT_COUNT
    }

    this.root = document.createElement('div')
    this.root.setAttribute('data-slot-picker', '')
    this.root.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:12500', 'display:flex', 'align-items:center', 'justify-content:center',
      'background:radial-gradient(ellipse at center, rgba(10,14,28,0.72), rgba(0,0,0,0.88))',
      'font-family:inherit', 'color:#eef', 'padding:16px', 'box-sizing:border-box',
      'animation:slot-picker-in 0.22s ease-out',
    ].join(';')
    if (!document.getElementById('slot-picker-style')) {
      const st = document.createElement('style')
      st.id = 'slot-picker-style'
      st.textContent = '@keyframes slot-picker-in{from{opacity:0;transform:scale(0.98)}to{opacity:1;transform:none}}'
      document.head.appendChild(st)
    }
    document.body.appendChild(this.root)
    window.addEventListener('keydown', this.onKey, true)
    this.render()
    this.raf = requestAnimationFrame(() => this.pollGamepad())
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  private rowCount(): number { return SAVE_SLOT_COUNT + 1 } // + ↩ Back

  private selectable(i: number): boolean {
    if (i === SAVE_SLOT_COUNT) return true
    return this.opts.mode === 'save' || this.metas[i] !== null
  }

  private render(): void {
    const title = this.opts.title ?? (this.opts.mode === 'save' ? 'RECORD THE JOURNEY' : 'CONTINUE')
    const panel = (inner: string) =>
      `<div style="width:min(480px,100%);max-height:calc(100dvh - 32px);overflow:auto;background:rgba(14,18,34,0.94);` +
      `border:1px solid rgba(255,255,255,0.22);border-radius:12px;box-shadow:0 0 40px rgba(200,220,255,0.18);padding:14px 14px 10px;">` +
      `<div style="text-align:center;font-size:13px;letter-spacing:4px;color:#dfe8ff;margin:2px 0 12px;text-shadow:0 0 12px rgba(200,220,255,0.7);">${esc(title)}</div>` +
      inner + '</div>'

    if (this.layer.kind === 'confirm') {
      const q = this.layer.question
      const opt = (i: number, label: string) => {
        const sel = this.confirmCursor === i
        return `<div data-confirm="${i}" style="padding:12px;margin:6px 0;border-radius:8px;text-align:center;cursor:pointer;touch-action:manipulation;` +
          `font-size:15px;letter-spacing:2px;${sel ? 'background:#f4f7ff;color:#111;font-weight:bold;' : 'background:rgba(255,255,255,0.06);color:#ccd;'}">${label}</div>`
      }
      this.root.innerHTML = panel(
        `<div style="text-align:center;font-size:14px;color:#eef;margin:6px 0 10px;">${esc(q)}</div>` + opt(0, 'YES') + opt(1, 'NO'),
      )
    } else {
      const rows: string[] = []
      for (let i = 0; i < SAVE_SLOT_COUNT; i++) rows.push(this.slotRow(i))
      const backSel = this.cursor === SAVE_SLOT_COUNT
      rows.push(`<div data-row="${SAVE_SLOT_COUNT}" style="padding:10px 12px;margin-top:6px;border-radius:8px;cursor:pointer;touch-action:manipulation;` +
        `font-size:13px;letter-spacing:2px;text-align:center;${backSel ? 'background:#f4f7ff;color:#111;font-weight:bold;' : 'color:#99a;'}">↩ Back</div>`)
      this.root.innerHTML = panel(rows.join(''))
    }
    this.bindTaps()
  }

  private slotRow(i: number): string {
    const m = this.metas[i]
    const sel = this.cursor === i
    const enabled = this.selectable(i)
    const base = `data-row="${i}" style="display:flex;gap:10px;align-items:center;padding:10px 12px;margin:5px 0;border-radius:8px;` +
      `cursor:${enabled ? 'pointer' : 'default'};touch-action:manipulation;min-height:48px;` +
      `${sel ? 'background:rgba(240,246,255,0.16);outline:2px solid #f4f7ff;' : 'background:rgba(255,255,255,0.04);'}` +
      `${enabled ? '' : 'opacity:0.4;'}"`
    const num = `<div style="flex:0 0 auto;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;` +
      `font-weight:bold;font-size:13px;${m ? 'background:#f4f7ff;color:#111;box-shadow:0 0 10px rgba(220,235,255,0.7);' : 'border:1px solid #556;color:#889;'}">${i + 1}</div>`
    if (!m) {
      return `<div ${base}>${num}<div style="flex:1;color:#889;font-size:13px;letter-spacing:2px;">— empty —</div></div>`
    }
    const dots = m.members.map(c => `<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${esc(c)};margin-right:3px;"></span>`).join('')
    return `<div ${base}>${num}` +
      `<div style="flex:1;min-width:0;">` +
        `<div style="display:flex;justify-content:space-between;gap:8px;font-size:14px;color:#fff;">` +
          `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.location || 'Somewhere on the island')}</span>` +
          `<span style="flex:0 0 auto;color:#ffd866;">Lv ${m.level}</span></div>` +
        `<div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;color:#aab;margin-top:3px;">` +
          `<span>${dots}${m.gold ? ` 🪙${m.gold}` : ''}</span>` +
          `<span style="flex:0 0 auto;">⏱ ${formatPlaytime(m.playtimeSec)} · ${esc(formatSavedAt(m.savedAt))}</span></div>` +
      `</div></div>`
  }

  private bindTaps(): void {
    const tap = (el: HTMLElement, fn: () => void) => {
      let sx = 0, sy = 0, down = false
      el.addEventListener('pointerdown', e => { down = true; sx = e.clientX; sy = e.clientY })
      el.addEventListener('pointerup', e => {
        if (!down) return
        down = false
        if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) return
        e.preventDefault()
        fn()
      })
      el.addEventListener('pointercancel', () => { down = false })
    }
    this.root.querySelectorAll<HTMLElement>('[data-row]').forEach(el => {
      const i = Number(el.dataset.row)
      tap(el, () => { this.cursor = i; this.confirm() })
    })
    this.root.querySelectorAll<HTMLElement>('[data-confirm]').forEach(el => {
      const i = Number(el.dataset.confirm)
      tap(el, () => { this.confirmCursor = i; this.confirm() })
    })
  }

  // ── Input ─────────────────────────────────────────────────────────────────

  private handleKey(e: KeyboardEvent): void {
    const code = e.code
    const handled = ['ArrowUp', 'ArrowDown', 'KeyW', 'KeyS', 'Enter', 'Space', 'KeyK', 'KeyL', 'Escape', 'Backspace',
      'ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD', 'KeyJ', 'KeyI', 'KeyX', 'KeyZ', 'Tab'].includes(code)
    // Swallow everything while open so nothing reaches gameplay / the title menu.
    e.stopImmediatePropagation()
    if (handled) e.preventDefault()
    if (e.repeat && !['ArrowUp', 'ArrowDown', 'KeyW', 'KeyS'].includes(code)) return
    if (code === 'ArrowUp' || code === 'KeyW') this.move(-1)
    else if (code === 'ArrowDown' || code === 'KeyS') this.move(1)
    else if (code === 'Enter' || code === 'Space' || code === 'KeyK') this.confirm()
    else if (code === 'KeyL' || code === 'Escape' || code === 'Backspace') this.back()
  }

  private pollGamepad(): void {
    if (active !== this) return
    const gp = navigator.getGamepads?.()?.find(g => g && g.connected) ?? null
    if (gp) {
      const up = !!gp.buttons[12]?.pressed || gp.axes[1] < -0.5
      const down = !!gp.buttons[13]?.pressed || gp.axes[1] > 0.5
      const a = !!gp.buttons[0]?.pressed
      const b = !!gp.buttons[1]?.pressed
      const now = performance.now()
      if (up && (!this.pad.up || now - this.lastNav > 320)) { this.move(-1); this.lastNav = now }
      else if (down && (!this.pad.down || now - this.lastNav > 320)) { this.move(1); this.lastNav = now }
      if (a && !this.pad.a) this.confirm()
      else if (b && !this.pad.b) this.back()
      this.pad = { up, down, a, b }
    }
    if (active === this) this.raf = requestAnimationFrame(() => this.pollGamepad())
  }

  private move(dir: number): void {
    if (this.layer.kind === 'confirm') {
      this.confirmCursor = this.confirmCursor === 0 ? 1 : 0
    } else {
      const n = this.rowCount()
      let i = this.cursor
      for (let k = 0; k < n; k++) {
        i = (i + dir + n) % n
        if (this.selectable(i)) break
      }
      this.cursor = i
    }
    this.opts.playSfx?.('click')
    this.render()
  }

  private confirm(): void {
    if (this.layer.kind === 'confirm') {
      const slot = this.layer.slot
      if (this.confirmCursor === 0) this.finish(slot)
      else { this.layer = { kind: 'list' }; this.opts.playSfx?.('click'); this.render() }
      return
    }
    if (this.cursor === SAVE_SLOT_COUNT) { this.back(); return }
    if (!this.selectable(this.cursor)) { this.opts.playSfx?.('dud'); return }
    const slot = this.cursor + 1
    const used = this.metas[this.cursor] !== null
    if (this.opts.mode === 'save' && used) {
      this.layer = { kind: 'confirm', slot, question: `Overwrite the journey in slot ${slot}?` }
      this.confirmCursor = 1
      this.opts.playSfx?.('click')
      this.render()
      return
    }
    if (this.opts.mode === 'load' && this.opts.confirmLoad) {
      this.layer = { kind: 'confirm', slot, question: this.opts.confirmLoad }
      this.confirmCursor = 1
      this.opts.playSfx?.('click')
      this.render()
      return
    }
    this.finish(slot)
  }

  private back(): void {
    if (this.layer.kind === 'confirm') {
      this.layer = { kind: 'list' }
      this.opts.playSfx?.('click')
      this.render()
      return
    }
    this.close(true)
  }

  private finish(slot: number): void {
    this.opts.playSfx?.('confirm')
    this.teardown()
    this.opts.onPick(slot)
  }

  close(notify: boolean): void {
    if (active !== this) return
    this.teardown()
    if (notify) this.opts.onCancel?.()
  }

  private teardown(): void {
    if (active === this) active = null
    cancelAnimationFrame(this.raf)
    window.removeEventListener('keydown', this.onKey, true)
    this.root.remove()
  }
}
