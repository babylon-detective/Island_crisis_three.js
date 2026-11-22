/**
 * AbilityMenu — one menu for both loops.
 *
 * Left: the nested hierarchy (Loop › Category). Right: the abilities listed
 * under the selected category (home path or cross-listed). Footer: the
 * ability's expression in BOTH contexts, so the player sees one verb with two
 * applications ("In battle: ice damage · In the field: freeze a puddle").
 *
 * Also provides a generic list picker (Teleport destinations).
 *
 * Input: keyboard handled internally (capture phase, so nothing leaks to the
 * game); gamepad/touch go through the public handle* methods / clicks.
 */
import type { AbilityContext, AbilityDefinition, TaxonomyNode } from './AbilityTypes'
import { ABILITY_TAXONOMY, pathLabel } from './AbilityCatalog'
import type { AbilitySystem } from './AbilitySystem'
import { ELEMENT_ICONS } from './StatusEffects'

interface Category {
  path: string[]
  label: string
  loop: TaxonomyNode
  abilities: AbilityDefinition[]
}

const OVERLAP_LABEL: Record<string, string> = {
  'context-shift': 'Type I · same verb, different function',
  'same-function': 'Type II · same function in both loops',
  'field-only': 'Field only',
  'battle-only': 'Battle only',
}

const STYLE_ID = 'ability-menu-style'
const CSS = `
#ability-menu{position:fixed;inset:0;z-index:13000;display:none;align-items:center;justify-content:center;
  background:rgba(4,8,16,.55);font-family:"Courier New",monospace;color:#eef3ff}
#ability-menu .am-win{width:min(920px,94vw);height:min(560px,86vh);display:grid;grid-template-columns:230px 1fr;
  grid-template-rows:auto 1fr auto;background:rgba(14,20,36,.96);border:1px solid #4b5e8c;border-radius:10px;
  box-shadow:0 10px 40px rgba(0,0,0,.6);overflow:hidden}
#ability-menu .am-head{grid-column:1/3;display:flex;justify-content:space-between;align-items:center;
  padding:10px 16px;border-bottom:1px solid #2c3a5c;background:rgba(40,56,96,.45)}
#ability-menu .am-title{font-size:17px;letter-spacing:2px;font-weight:bold}
#ability-menu .am-res{font-size:13px;color:#a9c4ff}
#ability-menu .am-tree{overflow:auto;border-right:1px solid #2c3a5c;padding:6px 0}
#ability-menu .am-loop{padding:8px 12px 2px;font-size:11px;letter-spacing:2px;color:#7f93c2;text-transform:uppercase}
#ability-menu .am-cat{padding:6px 12px 6px 22px;font-size:13px;cursor:pointer;display:flex;justify-content:space-between}
#ability-menu .am-cat.sel{background:rgba(110,150,255,.25);color:#fff}
#ability-menu .am-cat.empty{color:#56607a}
#ability-menu .am-list{overflow:auto;padding:6px}
#ability-menu .am-sub{font-size:11px;color:#7f93c2;padding:8px 8px 2px;letter-spacing:1px}
#ability-menu .am-row{display:grid;grid-template-columns:28px 1fr auto;gap:8px;align-items:center;padding:6px 8px;
  border-radius:6px;cursor:pointer;font-size:14px}
#ability-menu .am-row.sel{background:rgba(110,150,255,.28)}
#ability-menu .am-row.off{opacity:.42}
#ability-menu .am-row .cost{font-size:12px;color:#a9c4ff}
#ability-menu .am-row .ph{font-size:10px;color:#ffcf6b;margin-left:6px}
#ability-menu .am-foot{grid-column:1/3;border-top:1px solid #2c3a5c;padding:10px 16px;font-size:13px;min-height:84px;
  line-height:1.5;background:rgba(0,0,0,.25)}
#ability-menu .am-foot .ctx{color:#9fe6a0}
#ability-menu .am-foot .other{color:#8ea3cf}
#ability-menu .am-foot .why{color:#ff9d9d}
#ability-menu .am-keys{font-size:11px;color:#7f93c2;margin-top:4px}
`

export class AbilityMenu {
  private abilities: AbilitySystem
  private root: HTMLDivElement
  private win: HTMLDivElement
  private open = false
  private mode: 'abilities' | 'list' = 'abilities'
  private context: AbilityContext = 'field'
  private categories: Category[] = []
  private catIndex = 0
  private rowIndex = 0
  private onPick: ((id: string) => void) | null = null
  private onClose: (() => void) | null = null
  private listOptions: Array<{ id: string; label: string }> = []
  private listTitle = ''
  private listCb: ((id: string | null) => void) | null = null
  private boundKey = (e: KeyboardEvent) => this.handleKey(e)

  constructor(abilities: AbilitySystem) {
    this.abilities = abilities
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }
    this.root = document.createElement('div')
    this.root.id = 'ability-menu'
    this.win = document.createElement('div')
    this.win.className = 'am-win'
    this.root.appendChild(this.win)
    this.root.addEventListener('pointerdown', e => {
      if (e.target === this.root) this.cancel()
    })
    document.body.appendChild(this.root)
    window.addEventListener('keydown', this.boundKey, true)
  }

  isOpen(): boolean {
    return this.open
  }

  /** Open the ability browser for a context. `onPick` receives a usable ability id. */
  openAbilities(context: AbilityContext, onPick: (id: string) => void, onClose?: () => void): void {
    this.mode = 'abilities'
    this.context = context
    this.onPick = onPick
    this.onClose = onClose ?? null
    this.categories = this.buildCategories()
    const firstUsable = this.categories.findIndex(c => c.abilities.some(a => !this.abilities.checkUsable(a.id, context)))
    this.catIndex = Math.max(0, firstUsable)
    this.rowIndex = 0
    this.show()
  }

  /** Generic list picker. */
  openList(title: string, options: Array<{ id: string; label: string }>, cb: (id: string | null) => void): void {
    this.mode = 'list'
    this.listTitle = title
    this.listOptions = options
    this.listCb = cb
    this.rowIndex = 0
    this.show()
  }

  close(): void {
    if (!this.open) return
    this.open = false
    this.root.style.display = 'none'
    const cb = this.onClose
    this.onClose = null
    cb?.()
  }

  dispose(): void {
    window.removeEventListener('keydown', this.boundKey, true)
    this.root.remove()
  }

  // ── Input API (gamepad / external) ────────────────────────────────────────

  handleNavigate(dy: number): boolean {
    if (!this.open) return false
    const n = this.mode === 'list' ? this.listOptions.length : this.currentRows().length
    if (n > 0) this.rowIndex = (this.rowIndex + dy + n) % n
    this.render()
    return true
  }

  handleCategory(dx: number): boolean {
    if (!this.open || this.mode !== 'abilities' || !this.categories.length) return false
    this.catIndex = (this.catIndex + dx + this.categories.length) % this.categories.length
    this.rowIndex = 0
    this.render()
    return true
  }

  confirm(): boolean {
    if (!this.open) return false
    if (this.mode === 'list') {
      const opt = this.listOptions[this.rowIndex]
      const cb = this.listCb
      this.listCb = null
      this.close()
      cb?.(opt?.id ?? null)
      return true
    }
    const def = this.currentRows()[this.rowIndex]
    if (!def) return true
    if (this.abilities.checkUsable(def.id, this.context)) {
      this.flashFooter()
      return true
    }
    const pick = this.onPick
    this.onClose = null
    this.close()
    pick?.(def.id)
    return true
  }

  cancel(): boolean {
    if (!this.open) return false
    if (this.mode === 'list') {
      const cb = this.listCb
      this.listCb = null
      this.close()
      cb?.(null)
      return true
    }
    this.close()
    return true
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private show(): void {
    this.open = true
    this.root.style.display = 'flex'
    this.render()
  }

  private handleKey(e: KeyboardEvent): void {
    if (!this.open) return
    const code = e.code
    let handled = true
    if (code === 'ArrowUp' || code === 'KeyW') this.handleNavigate(-1)
    else if (code === 'ArrowDown' || code === 'KeyS') this.handleNavigate(1)
    else if (code === 'ArrowLeft' || code === 'KeyA') this.handleCategory(-1)
    else if (code === 'ArrowRight' || code === 'KeyD') this.handleCategory(1)
    else if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space' || code === 'KeyJ') this.confirm()
    else if (code === 'Escape' || code === 'KeyL' || code === 'KeyQ' || code === 'Backspace') this.cancel()
    else handled = code !== 'F2'
    if (handled) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  }

  /**
   * Flattens the taxonomy to Loop › Category entries. Abilities appear under
   * their home path and every `alsoListedUnder` path. Only categories with
   * learned abilities are shown; combat-only categories are hidden in the
   * field and vice-versa, except Shared which always shows.
   */
  private buildCategories(): Category[] {
    const learned = this.abilities.getAllDefinitions().filter(d => this.abilities.isLearned(d.id))
    const out: Category[] = []
    for (const loop of ABILITY_TAXONOMY.children ?? []) {
      if (this.context === 'battle' && loop.id === 'field') continue
      if (this.context === 'field' && loop.id === 'combat') continue
      for (const cat of loop.children ?? []) {
        const prefix = [loop.id, cat.id]
        const inCat = learned.filter(d =>
          [d.path, ...(d.alsoListedUnder ?? [])].some(p => p[0] === prefix[0] && p[1] === prefix[1]))
        if (!inCat.length) continue
        out.push({ path: prefix, label: cat.label, loop, abilities: this.sortAbilities(inCat, prefix) })
      }
    }
    return out
  }

  private sortAbilities(defs: AbilityDefinition[], prefix: string[]): AbilityDefinition[] {
    const sub = (d: AbilityDefinition) => {
      const p = [d.path, ...(d.alsoListedUnder ?? [])].find(x => x[0] === prefix[0] && x[1] === prefix[1])
      return p?.[2] ?? ''
    }
    return [...defs].sort((a, b) => sub(a).localeCompare(sub(b)) || (a.series ?? a.id).localeCompare(b.series ?? b.id) || (a.tier ?? 0) - (b.tier ?? 0))
  }

  private subOf(d: AbilityDefinition, prefix: string[]): string[] | null {
    const p = [d.path, ...(d.alsoListedUnder ?? [])].find(x => x[0] === prefix[0] && x[1] === prefix[1])
    return p && p.length > 2 ? p : null
  }

  private currentRows(): AbilityDefinition[] {
    return this.categories[this.catIndex]?.abilities ?? []
  }

  private render(): void {
    if (this.mode === 'list') return this.renderList()
    const a = this.abilities
    const charges = a.getCharges()
    const chargeText = this.context === 'battle'
      ? ` · ${(['earth', 'water', 'fire', 'wind'] as const).map(e => `${ELEMENT_ICONS[e]}${charges[e]}`).join(' ')}`
      : ''
    const title = this.context === 'battle' ? 'ABILITIES · BATTLE' : 'ABILITIES · FIELD'

    let tree = ''
    let lastLoop = ''
    this.categories.forEach((c, i) => {
      if (c.loop.id !== lastLoop) {
        tree += `<div class="am-loop">${esc(c.loop.label)}</div>`
        lastLoop = c.loop.id
      }
      const usable = c.abilities.filter(d => !a.checkUsable(d.id, this.context)).length
      tree += `<div class="am-cat${i === this.catIndex ? ' sel' : ''}${usable ? '' : ' empty'}" data-cat="${i}">` +
        `<span>${esc(c.label)}</span><span>${usable}/${c.abilities.length}</span></div>`
    })

    const cat = this.categories[this.catIndex]
    let list = ''
    if (!cat) {
      list = '<div class="am-sub">No abilities learned.</div>'
    } else {
      let lastSub = ''
      cat.abilities.forEach((d, i) => {
        const sub = this.subOf(d, cat.path)
        const subKey = sub?.join('/') ?? ''
        if (subKey !== lastSub && sub) {
          list += `<div class="am-sub">${esc(pathLabel(sub).split(' › ').slice(2).join(' › '))}</div>`
        }
        lastSub = subKey
        const why = a.checkUsable(d.id, this.context)
        const cost = d.battle?.charges && this.context === 'battle' ? `${d.battle.charges}✦` : `${d.cost} EP`
        list += `<div class="am-row${i === this.rowIndex ? ' sel' : ''}${why ? ' off' : ''}" data-row="${i}">` +
          `<span>${d.icon}</span><span>${esc(d.name)}${d.nameStatus === 'placeholder' ? '<span class="ph">name TBD</span>' : ''}</span>` +
          `<span class="cost">${ELEMENT_ICONS[d.element]} ${cost}</span></div>`
      })
    }

    const sel = this.currentRows()[this.rowIndex]
    let foot = '<div class="am-keys">W/S select · A/D category · Enter use · Esc close</div>'
    if (sel) {
      const why = a.checkUsable(sel.id, this.context)
      const here = a.describeFor(sel, this.context)
      const otherCtx: AbilityContext = this.context === 'battle' ? 'field' : 'battle'
      const other = (otherCtx === 'battle' ? sel.battle : sel.field)?.summary
      foot =
        `<div><b>${sel.icon} ${esc(sel.name)}</b> · ${esc(pathLabel(sel.path))} · <i>${OVERLAP_LABEL[sel.overlap]}</i></div>` +
        `<div class="ctx">${this.context === 'battle' ? 'In battle' : 'In the field'}: ${esc(here)}</div>` +
        (other ? `<div class="other">${otherCtx === 'battle' ? 'In battle' : 'In the field'}: ${esc(other)}</div>` : '') +
        (why ? `<div class="why">${esc(why)}</div>` : '') + foot
    }

    this.win.innerHTML =
      `<div class="am-head"><span class="am-title">${title}</span>` +
      `<span class="am-res">EP ${a.getEP()}/${a.getMaxEP()}${chargeText}</span></div>` +
      `<div class="am-tree">${tree}</div><div class="am-list">${list}</div><div class="am-foot">${foot}</div>`

    this.win.querySelectorAll<HTMLElement>('[data-cat]').forEach(el => {
      el.onclick = () => { this.catIndex = Number(el.dataset.cat); this.rowIndex = 0; this.render() }
    })
    this.win.querySelectorAll<HTMLElement>('[data-row]').forEach(el => {
      el.onclick = () => {
        const i = Number(el.dataset.row)
        if (i === this.rowIndex) this.confirm()
        else { this.rowIndex = i; this.render() }
      }
    })
    this.win.querySelector('.am-row.sel')?.scrollIntoView({ block: 'nearest' })
  }

  private renderList(): void {
    const rows = this.listOptions.map((o, i) =>
      `<div class="am-row${i === this.rowIndex ? ' sel' : ''}" data-row="${i}"><span>➤</span><span>${esc(o.label)}</span><span></span></div>`).join('')
    this.win.innerHTML =
      `<div class="am-head"><span class="am-title">${esc(this.listTitle)}</span><span class="am-res"></span></div>` +
      `<div class="am-tree"></div><div class="am-list">${rows || '<div class="am-sub">Nothing available.</div>'}</div>` +
      `<div class="am-foot"><div class="am-keys">W/S select · Enter confirm · Esc cancel</div></div>`
    this.win.querySelectorAll<HTMLElement>('[data-row]').forEach(el => {
      el.onclick = () => { this.rowIndex = Number(el.dataset.row); this.confirm() }
    })
  }

  private flashFooter(): void {
    const foot = this.win.querySelector<HTMLElement>('.am-foot')
    if (!foot) return
    foot.style.background = 'rgba(160,40,40,.45)'
    setTimeout(() => { foot.style.background = '' }, 180)
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
