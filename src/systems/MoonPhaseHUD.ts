/**
 * MoonPhaseHUD — small moon icon, top-center, showing MoonCycle's phase
 * (new / waxing / full / waning, or the rare eclipse), with four pips below
 * marking the position in the rotation; the current pip fills as steps add up.
 * Colours stay inside the tonal range (no pure white / black).
 */
import type { MoonCycle, MoonPhase } from './MoonCycle'

const LIT = '#d8d2c0'
const DARK = '#2a2d36'
const RIM = 'rgba(216,210,192,0.35)'
const ECLIPSE = '#a4502e'

const R = 13
const C = 16

function moonSvg(phase: MoonPhase): string {
  const disc = (fill: string, extra = '') => `<circle cx="${C}" cy="${C}" r="${R}" fill="${fill}" ${extra}/>`
  // Half-disc paths: right half (waxing, lit from the right) / left half (waning).
  const right = `M ${C} ${C - R} A ${R} ${R} 0 0 1 ${C} ${C + R} A ${R * 0.35} ${R} 0 0 1 ${C} ${C - R} Z`
  const left = `M ${C} ${C - R} A ${R} ${R} 0 0 0 ${C} ${C + R} A ${R * 0.35} ${R} 0 0 0 ${C} ${C - R} Z`
  let body: string
  switch (phase) {
    case 'new':
      body = disc(DARK, `stroke="${RIM}" stroke-width="1.2"`)
      break
    case 'waxing':
      body = disc(DARK, `stroke="${RIM}" stroke-width="1"`) + `<path d="${right}" fill="${LIT}"/>`
      break
    case 'full':
      body = `<circle cx="${C}" cy="${C}" r="${R + 2.5}" fill="rgba(216,210,192,0.12)"/>` + disc(LIT) +
        `<circle cx="${C - 4}" cy="${C - 3}" r="2.6" fill="rgba(42,45,54,0.12)"/><circle cx="${C + 4}" cy="${C + 4}" r="1.8" fill="rgba(42,45,54,0.1)"/>`
      break
    case 'waning':
      body = disc(DARK, `stroke="${RIM}" stroke-width="1"`) + `<path d="${left}" fill="${LIT}"/>`
      break
    case 'eclipse':
      body = `<circle cx="${C}" cy="${C}" r="${R + 2.8}" fill="none" stroke="rgba(164,80,46,0.45)" stroke-width="1.6"/>` +
        `<defs><radialGradient id="moon-ecl" cx="0.4" cy="0.4" r="0.7"><stop offset="0" stop-color="#c06a3e"/><stop offset="1" stop-color="#5a2418"/></radialGradient></defs>` +
        disc('url(#moon-ecl)')
      break
  }
  return `<svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">${body}</svg>`
}

export class MoonPhaseHUD {
  private root: HTMLDivElement
  private icon: HTMLDivElement
  private pips: HTMLSpanElement[] = []
  private shownPhase: MoonPhase | null = null
  private unsubscribe: () => void
  private lastProgress = -1

  constructor(private cycle: MoonCycle) {
    const style = document.createElement('style')
    style.textContent =
      '@keyframes moon-hud-pulse{0%{transform:scale(1);filter:none}35%{transform:scale(1.35);filter:drop-shadow(0 0 8px #a4502e)}100%{transform:scale(1);filter:none}}'
    document.head.appendChild(style)

    this.root = document.createElement('div')
    this.root.id = 'moon-phase-hud'
    this.root.style.cssText =
      'position:fixed;top:calc(8px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);' +
      'display:flex;flex-direction:column;align-items:center;gap:3px;pointer-events:none;z-index:9800;' +
      'filter:drop-shadow(0 1px 3px rgba(10,12,16,0.7));'
    this.icon = document.createElement('div')
    this.icon.style.cssText = 'width:32px;height:32px;transition:opacity 0.35s ease;'
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;gap:4px;'
    for (let i = 0; i < 4; i++) {
      const pip = document.createElement('span')
      pip.style.cssText = `width:7px;height:3px;border-radius:2px;background:rgba(216,210,192,0.22);overflow:hidden;position:relative;`
      pip.innerHTML = '<i style="position:absolute;left:0;top:0;bottom:0;width:0;background:' + LIT + ';"></i>'
      row.appendChild(pip)
      this.pips.push(pip)
    }
    this.root.append(this.icon, row)
    document.body.appendChild(this.root)

    this.unsubscribe = cycle.onChange(() => this.refresh())
    this.refresh()
  }

  /** Call every frame (cheap — only touches the DOM when progress changes). */
  update(): void {
    const p = this.cycle.getProgress()
    if (p !== this.lastProgress) this.refreshPips()
  }

  setVisible(visible: boolean): void {
    this.root.style.display = visible ? 'flex' : 'none'
  }

  private refresh(): void {
    const phase = this.cycle.getPhase()
    if (phase !== this.shownPhase) {
      const first = this.shownPhase === null
      this.shownPhase = phase
      this.root.title = `${phase} moon`
      if (first) {
        this.icon.innerHTML = moonSvg(phase)
      } else {
        this.icon.style.opacity = '0'
        window.setTimeout(() => {
          this.icon.innerHTML = moonSvg(phase)
          this.icon.style.opacity = '1'
          if (phase === 'eclipse') {
            this.icon.style.animation = 'none'
            void this.icon.offsetWidth
            this.icon.style.animation = 'moon-hud-pulse 1.4s ease-out 2'
          }
        }, 350)
      }
    }
    this.refreshPips()
  }

  private refreshPips(): void {
    const idx = this.cycle.getPhaseIndex()
    const progress = this.cycle.getProgress()
    this.lastProgress = progress
    const eclipse = this.cycle.hasEclipseThisRotation()
    this.pips.forEach((pip, i) => {
      const fill = pip.firstElementChild as HTMLElement
      fill.style.width = i < idx ? '100%' : i === idx ? `${Math.round(progress * 100)}%` : '0'
      // The eclipse is a surprise — tint its pip only once it arrives.
      fill.style.background = i === 2 && eclipse && idx >= 2 ? ECLIPSE : LIT
    })
  }

  dispose(): void {
    this.unsubscribe()
    this.root.remove()
  }
}
