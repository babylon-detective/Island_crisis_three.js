/**
 * ABILITIES card for the system Menu (MenuSystem carousel).
 *
 * Mobile-first: one column inside the 420px card. The nested hierarchy is a
 * collapsible tree — Loop › Category › abilities — navigated with ▲▼ and the
 * universal confirm (expand / collapse). The detail box always shows the
 * highlighted ability's expression in BOTH loops, so the player reads one
 * verb with its battle and field applications side by side.
 *
 * Abilities are used from the Quick Menu ring (J / gamepad X / ⚡) in the
 * field and from the ABL action icon in battle; which ones appear there is
 * chosen on the LOADOUT card. This card is the reference view.
 */
import type { MenuCard } from '../MenuSystem'
import type { AbilityDefinition, TaxonomyNode } from './AbilityTypes'
import { ABILITY_TAXONOMY, pathLabel } from './AbilityCatalog'
import type { AbilitySystem } from './AbilitySystem'
import { ELEMENT_ICONS } from './StatusEffects'

type Row =
  | { kind: 'loop'; key: string; node: TaxonomyNode; learned: number; total: number }
  | { kind: 'cat'; key: string; node: TaxonomyNode; path: string[]; learned: number; total: number }
  | { kind: 'ability'; key: string; def: AbilityDefinition; sub: string }

const OVERLAP_LABEL: Record<string, string> = {
  'context-shift': 'Same verb, different function per loop',
  'same-function': 'Same function in both loops',
  'field-only': 'Field only',
  'battle-only': 'Battle only',
}

export function createAbilitiesMenuCard(abilities: AbilitySystem): MenuCard {
  const expanded = new Set<string>((ABILITY_TAXONOMY.children ?? []).map(l => l.id))
  let cursorKey = ''
  let el: HTMLDivElement | null = null

  const inCategory = (d: AbilityDefinition, path: string[]) =>
    [d.path, ...(d.alsoListedUnder ?? [])].find(p => p[0] === path[0] && p[1] === path[1]) ?? null

  const buildRows = (): Row[] => {
    const all = abilities.getAllDefinitions()
    const rows: Row[] = []
    for (const loop of ABILITY_TAXONOMY.children ?? []) {
      const loopDefs = all.filter(d => [d.path, ...(d.alsoListedUnder ?? [])].some(p => p[0] === loop.id))
      rows.push({
        kind: 'loop', key: loop.id, node: loop,
        learned: loopDefs.filter(d => abilities.isLearned(d.id)).length, total: loopDefs.length,
      })
      if (!expanded.has(loop.id)) continue
      for (const cat of loop.children ?? []) {
        const path = [loop.id, cat.id]
        const defs = all.filter(d => inCategory(d, path))
        const learned = defs.filter(d => abilities.isLearned(d.id))
        const key = path.join('/')
        rows.push({ kind: 'cat', key, node: cat, path, learned: learned.length, total: defs.length })
        if (!expanded.has(key)) continue
        const sorted = learned
          .map(def => ({ def, sub: inCategory(def, path)?.[2] ?? '' }))
          .sort((a, b) => a.sub.localeCompare(b.sub) || (a.def.series ?? a.def.id).localeCompare(b.def.series ?? b.def.id) || (a.def.tier ?? 0) - (b.def.tier ?? 0))
        for (const { def, sub } of sorted) {
          const subLabel = sub ? (cat.children?.find(c => c.id === sub)?.label ?? sub) : ''
          rows.push({ kind: 'ability', key: `${key}/${def.id}`, def, sub: subLabel })
        }
      }
    }
    return rows
  }

  const cursorIndex = (rows: Row[]) => Math.max(0, rows.findIndex(r => r.key === cursorKey))

  const toggle = (row: Row) => {
    if (row.kind === 'ability') return
    if (row.kind === 'cat' && row.learned === 0) return
    if (expanded.has(row.key)) expanded.delete(row.key)
    else expanded.add(row.key)
  }

  const detail = (row: Row | undefined): string => {
    if (!row) return ''
    if (row.kind === 'loop') {
      return `<div class="amc-d-title">${esc(row.node.label)}</div>` +
        `<div class="amc-d-dim">${esc(row.node.description ?? '')}</div>` +
        `<div class="amc-d-dim">${row.learned} of ${row.total} learned</div>`
    }
    if (row.kind === 'cat') {
      const subs = (row.node.children ?? []).map(c => c.label).join(' · ')
      return `<div class="amc-d-title">${esc(pathLabel(row.path))}</div>` +
        (subs ? `<div class="amc-d-dim">${esc(subs)}</div>` : '') +
        `<div class="amc-d-dim">${row.learned} of ${row.total} learned</div>`
    }
    const d = row.def
    const cost = d.battle?.charges ? `${d.cost} EP · ${d.battle.charges} charge` : `${d.cost} EP`
    return `<div class="amc-d-title">${d.icon} ${esc(d.name)} <span class="amc-d-dim">${ELEMENT_ICONS[d.element]} ${cost}</span></div>` +
      `<div class="amc-d-dim">${esc(pathLabel(d.path))} · ${OVERLAP_LABEL[d.overlap] ?? d.overlap}</div>` +
      `<div class="amc-d-b">⚔ Battle: ${esc(d.battle?.summary ?? '—')}</div>` +
      `<div class="amc-d-f">🧭 Field: ${esc(d.field?.summary ?? '—')}</div>`
  }

  const render = () => {
    if (!el) return
    const rows = buildRows()
    const ci = cursorIndex(rows)
    cursorKey = rows[ci]?.key ?? ''
    const list = rows.map((r, i) => {
      const sel = i === ci ? ' sel' : ''
      if (r.kind === 'loop') {
        return `<div class="amc-row amc-loop${sel}" data-i="${i}"><span>${expanded.has(r.key) ? '▾' : '▸'} ${esc(r.node.label.toUpperCase())}</span><span>${r.learned}/${r.total}</span></div>`
      }
      if (r.kind === 'cat') {
        const empty = r.learned === 0 ? ' empty' : ''
        const arrow = r.learned === 0 ? '·' : expanded.has(r.key) ? '▾' : '▸'
        return `<div class="amc-row amc-cat${sel}${empty}" data-i="${i}"><span>${arrow} ${esc(r.node.label)}</span><span>${r.learned}/${r.total}</span></div>`
      }
      const blocked = abilities.checkUsable(r.def.id, 'field') && abilities.checkUsable(r.def.id, 'battle') ? ' off' : ''
      return `<div class="amc-row amc-ab${sel}${blocked}" data-i="${i}"><span>${r.def.icon} ${esc(r.def.name)}</span>` +
        `<span class="amc-sub">${esc(r.sub)}</span></div>`
    }).join('')
    el.innerHTML =
      `<div class="amc-head">EP ${abilities.getEP()}/${abilities.getMaxEP()}</div>` +
      `<div class="amc-list">${list}</div>` +
      `<div class="amc-detail">${detail(rows[ci])}</div>`
    el.querySelectorAll<HTMLElement>('[data-i]').forEach(rowEl => {
      rowEl.addEventListener('click', () => {
        const r = buildRows()[Number(rowEl.dataset.i)]
        if (!r) return
        if (r.key === cursorKey) toggle(r)
        cursorKey = r.key
        render()
      })
    })
    // Scroll only the list (scrollIntoView would also shift the card carousel).
    const listEl = el.querySelector<HTMLElement>('.amc-list')
    const selEl = el.querySelector<HTMLElement>('.amc-row.sel')
    if (listEl && selEl) {
      const top = selEl.offsetTop
      if (top < listEl.scrollTop) listEl.scrollTop = top
      else if (top + selEl.offsetHeight > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = top + selEl.offsetHeight - listEl.clientHeight
    }
  }

  ensureStyle()
  return {
    id: 'abilities',
    title: 'ABILITIES',
    build: () => '',
    onMount: cardEl => {
      el = cardEl
      el.classList.add('amc')
      render()
    },
    onNavigate: dir => {
      const rows = buildRows()
      if (!rows.length) return false
      const i = (cursorIndex(rows) + dir + rows.length) % rows.length
      cursorKey = rows[i].key
      render()
      return true
    },
    onConfirm: () => {
      const rows = buildRows()
      const r = rows[cursorIndex(rows)]
      if (!r) return false
      toggle(r)
      render()
      return true
    },
  }
}

function ensureStyle(): void {
  if (document.getElementById('ability-menu-card-style')) return
  const style = document.createElement('style')
  style.id = 'ability-menu-card-style'
  style.textContent = `
.amc{gap:6px!important}
.amc .amc-head{font-size:12px;color:#a9c4ff;text-align:right}
.amc .amc-list{position:relative;max-height:min(38vh,300px);overflow-y:auto;-webkit-overflow-scrolling:touch;
  border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:2px}
.amc .amc-row{display:flex;justify-content:space-between;align-items:center;gap:8px;min-height:36px;
  padding:0 8px;border-radius:6px;cursor:pointer;font-size:13px;touch-action:manipulation}
.amc .amc-row.sel{background:rgba(255,216,102,.16);outline:1px solid rgba(255,216,102,.45)}
.amc .amc-loop{color:#ffd866;font-weight:bold;letter-spacing:1px;font-size:12px}
.amc .amc-cat{padding-left:18px;color:#dfe6f3}
.amc .amc-cat.empty{color:#5c6576}
.amc .amc-ab{padding-left:32px;color:#eefcff}
.amc .amc-ab.off{opacity:.5}
.amc .amc-sub{font-size:10px;color:#7f8a9a;text-align:right}
.amc .amc-detail{min-height:72px;font-size:12px;line-height:1.45;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,.05)}
.amc .amc-d-title{font-size:14px;font-weight:bold;color:#fff}
.amc .amc-d-dim{color:#8e9bb3;font-weight:normal;font-size:11px}
.amc .amc-d-b{color:#ffb38a}
.amc .amc-d-f{color:#9fe6a0}
`
  document.head.appendChild(style)
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
