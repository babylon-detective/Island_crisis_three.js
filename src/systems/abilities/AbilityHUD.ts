/**
 * AbilityHUD — field-loop feedback for the ability system:
 *   - toast messages (cast results, effect expiry)
 *   - EP / status / active-effect chip
 *   - contextual hint: "❄️ Frost → freeze into a pillar  [J]"
 */
import type { AbilitySystem } from './AbilitySystem'
import { STATUS_LABELS } from './StatusEffects'

export class AbilityHUD {
  private abilities: AbilitySystem
  private toastBox: HTMLDivElement
  private chip: HTMLDivElement
  private hint: HTMLDivElement
  private hintTimer = 0
  private visible = true

  constructor(abilities: AbilitySystem) {
    this.abilities = abilities

    this.toastBox = document.createElement('div')
    this.toastBox.id = 'ability-toasts'
    this.toastBox.style.cssText =
      'position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:12050;display:flex;flex-direction:column;' +
      'align-items:center;gap:6px;pointer-events:none;font-family:"Courier New",monospace;'
    document.body.appendChild(this.toastBox)

    this.chip = document.createElement('div')
    this.chip.id = 'ability-chip'
    this.chip.style.cssText =
      'position:fixed;left:12px;bottom:12px;z-index:12040;padding:5px 10px;border-radius:6px;background:rgba(10,16,30,.7);' +
      'color:#bcd0ff;font:12px "Courier New",monospace;pointer-events:none;border:1px solid rgba(110,140,220,.35)'
    document.body.appendChild(this.chip)

    this.hint = document.createElement('div')
    this.hint.id = 'ability-hint'
    this.hint.style.cssText =
      'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:12040;padding:5px 12px;border-radius:14px;' +
      'background:rgba(30,40,80,.75);color:#e6ecff;font:13px "Courier New",monospace;pointer-events:none;display:none;' +
      'border:1px solid rgba(140,170,255,.5)'
    document.body.appendChild(this.hint)
  }

  toast(message: string, tone: 'ok' | 'fail' | 'info' = 'info'): void {
    const el = document.createElement('div')
    const color = tone === 'ok' ? '#b9ffcb' : tone === 'fail' ? '#ffc2c2' : '#e6ecff'
    el.style.cssText =
      `padding:6px 14px;border-radius:8px;background:rgba(10,16,30,.85);color:${color};font-size:14px;` +
      'max-width:70vw;text-align:center;transition:opacity .4s;border:1px solid rgba(255,255,255,.12)'
    el.textContent = message
    this.toastBox.appendChild(el)
    while (this.toastBox.children.length > 4) this.toastBox.firstChild?.remove()
    setTimeout(() => { el.style.opacity = '0' }, 2600)
    setTimeout(() => el.remove(), 3100)
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.chip.style.display = visible ? 'block' : 'none'
    if (!visible) this.hint.style.display = 'none'
  }

  /** Call each frame while exploring. */
  update(dt: number): void {
    if (!this.visible) return
    const a = this.abilities
    const leader = a.getLeader()
    const status = leader ? leader.status.list().map(s => STATUS_LABELS[s.id].icon).join('') : ''
    const effects = a.getActiveEffects().map(e => `${e.id} ${Math.ceil(e.remaining)}s`).join(' · ')
    this.chip.textContent = `✦ EP ${a.getEP()}/${a.getMaxEP()}${status ? '  ' + status : ''}${effects ? '  · ' + effects : ''}  [J · X]`

    this.hintTimer -= dt
    if (this.hintTimer > 0) return
    this.hintTimer = 0.25
    const h = a.getFieldHint()
    const field = a.getField()
    if (!h || !field) {
      this.hint.style.display = 'none'
      return
    }
    const verbs = h.verbs.slice(0, 3).map(v => `${v.icon} ${v.name} → ${field.hintFor(h.target, v.id)}`).join('   ')
    this.hint.textContent = `${field.labelOf(h.target)}: ${verbs}`
    this.hint.style.display = 'block'
  }

  dispose(): void {
    this.toastBox.remove()
    this.chip.remove()
    this.hint.remove()
  }
}
