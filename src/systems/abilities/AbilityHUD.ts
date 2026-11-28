/**
 * AbilityHUD — field-loop feedback for the ability system: toast messages
 * (cast results, effect expiry). There is no persistent EP chip or control
 * hint — EP is shown on the ability slots of the Quick Menu and in the Deep Menu.
 */
import type { AbilitySystem } from './AbilitySystem'

export class AbilityHUD {
  private toastBox: HTMLDivElement

  constructor(_abilities: AbilitySystem) {
    this.toastBox = document.createElement('div')
    this.toastBox.id = 'ability-toasts'
    this.toastBox.style.cssText =
      'position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:12050;display:flex;flex-direction:column;' +
      'align-items:center;gap:6px;pointer-events:none;font-family:"Courier New",monospace;'
    document.body.appendChild(this.toastBox)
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

  /** Kept for callers; the HUD has no persistent elements to hide. */
  setVisible(_visible: boolean): void {}

  /** Kept for callers; nothing to update per frame. */
  update(_dt: number): void {}

  dispose(): void {
    this.toastBox.remove()
  }
}
