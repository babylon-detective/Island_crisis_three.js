/**
 * ChoicePicker — minimal one-row chooser used by field abilities that need a
 * destination (Teleport). Follows the universal control scheme:
 *   ← / → (A/D, d-pad, stick) move the highlight, K / gamepad A confirms.
 * There is no cancel button: the last slot is an explicit opt-out ("Stay").
 * Touch: tap a slot.
 */
export interface ChoiceOption { id: string; label: string }

const STYLE_ID = 'choice-picker-style'
const CSS = `
#choice-picker{position:fixed;left:50%;bottom:max(96px,14vh);transform:translateX(-50%);z-index:13000;display:none;
  width:min(420px,calc(100vw - 24px));box-sizing:border-box;padding:10px;border-radius:12px;
  background:rgba(14,20,36,.95);border:1px solid #4b5e8c;font-family:"Courier New",monospace;color:#eef3ff;
  box-shadow:0 8px 30px rgba(0,0,0,.55)}
#choice-picker .cp-title{font-size:14px;letter-spacing:1px;text-align:center;margin-bottom:8px}
#choice-picker .cp-row{display:flex;flex-wrap:wrap;gap:6px;justify-content:center}
#choice-picker .cp-opt{min-height:44px;min-width:72px;padding:0 12px;border-radius:8px;border:1px solid #3a4a72;
  background:rgba(40,56,96,.5);color:inherit;font:inherit;font-size:13px;cursor:pointer}
#choice-picker .cp-opt.sel{background:rgba(110,150,255,.4);border-color:#a9c4ff}
#choice-picker .cp-opt.out{color:#a9b4cf}
#choice-picker .cp-keys{font-size:11px;color:#7f93c2;text-align:center;margin-top:6px}
`

const OPT_OUT_ID = '__stay__'

export class ChoicePicker {
  private root: HTMLDivElement
  private options: ChoiceOption[] = []
  private index = 0
  private title = ''
  private cb: ((id: string | null) => void) | null = null
  private boundKey = (e: KeyboardEvent) => this.handleKey(e)

  constructor() {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }
    this.root = document.createElement('div')
    this.root.id = 'choice-picker'
    document.body.appendChild(this.root)
  }

  isOpen(): boolean {
    return this.cb !== null
  }

  open(title: string, options: ChoiceOption[], cb: (id: string | null) => void, optOutLabel = '↩ Stay'): void {
    if (this.cb) this.finish(null)
    this.title = title
    this.options = [...options, { id: OPT_OUT_ID, label: optOutLabel }]
    this.index = 0
    this.cb = cb
    this.render()
    this.root.style.display = 'block'
    window.addEventListener('keydown', this.boundKey, true)
  }

  navigate(dir: number): void {
    if (!this.cb || this.options.length === 0) return
    this.index = (this.index + (dir > 0 ? 1 : -1) + this.options.length) % this.options.length
    this.render()
  }

  confirm(): void {
    if (!this.cb) return
    const opt = this.options[this.index]
    this.finish(opt && opt.id !== OPT_OUT_ID ? opt.id : null)
  }

  private finish(id: string | null): void {
    const cb = this.cb
    this.cb = null
    this.root.style.display = 'none'
    window.removeEventListener('keydown', this.boundKey, true)
    cb?.(id)
  }

  private handleKey(e: KeyboardEvent): void {
    if (!this.cb) return
    const k = e.code
    if (k === 'KeyA' || k === 'ArrowLeft' || k === 'KeyW' || k === 'ArrowUp') this.navigate(-1)
    else if (k === 'KeyD' || k === 'ArrowRight' || k === 'KeyS' || k === 'ArrowDown') this.navigate(1)
    else if (k === 'KeyK' || k === 'Enter') { if (!e.repeat) this.confirm() }
    else return
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  private render(): void {
    this.root.innerHTML = ''
    const title = document.createElement('div')
    title.className = 'cp-title'
    title.textContent = this.title
    const row = document.createElement('div')
    row.className = 'cp-row'
    this.options.forEach((o, i) => {
      const b = document.createElement('button')
      b.className = 'cp-opt' + (i === this.index ? ' sel' : '') + (o.id === OPT_OUT_ID ? ' out' : '')
      b.textContent = o.label
      b.addEventListener('pointerdown', e => {
        e.preventDefault()
        e.stopPropagation()
        this.index = i
        this.confirm()
      })
      row.appendChild(b)
    })
    const keys = document.createElement('div')
    keys.className = 'cp-keys'
    keys.textContent = '◀ ▶ choose · K / Ⓐ confirm'
    this.root.append(title, row, keys)
  }
}
