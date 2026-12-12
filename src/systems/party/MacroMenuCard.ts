/**
 * MACRO card for the Deep Menu (I / gamepad Y / ≡).
 *
 * A macro is one round of commands for the whole party. In battle,
 * J / gamepad X / AUT opens the Auto menu; its Macros entry repeats the chosen
 * macro every round until L / B / right click stops it.
 *
 * Rows (▲▼ to move, confirm to change):
 *   MACRO   — which of the 4 macros you are editing
 *   NAME    — cycle a preset name
 *   per party member:
 *     DO      — Attack → Ability → Item → Guard
 *     WITH    — which ability / item (cycles the member's options)
 *     TARGET  — Focus / Weakest foe / Toughest foe / Weakest ally / Self
 * The fixed rows stay put; member rows scroll with the highlight kept on screen.
 */
import { type MenuCard, bindMenuTap } from '../MenuSystem'
import type { AbilitySystem } from '../abilities/AbilitySystem'
import type { ItemSystem } from '../ItemSystem'
import { type PartyRoster, type MemberId, ALLY_DEFS, PLAYER_COLOR } from './PartyRoster'
import {
  type MacroActionKind, type MacroEntry, type MacroTargetRule,
  DEFAULT_ENTRY, MACRO_NAMES, MAX_MACROS, TARGET_RULE_LABEL,
  getMacro, getMacros, setMacroEntry, setMacroName,
} from './MacroConfig'

export interface MacroCardDeps {
  abilities: AbilitySystem
  items: ItemSystem
  roster: PartyRoster
  playSfx?: (id: 'click' | 'confirm' | 'dud') => void
}

type Row =
  | { kind: 'macro' }
  | { kind: 'name' }
  | { kind: 'do' | 'with' | 'target'; member: MemberId }

const KINDS: MacroActionKind[] = ['attack', 'ability', 'item', 'guard']
const KIND_LABEL: Record<MacroActionKind, string> = { attack: '⚔ Attack', ability: '✨ Ability', item: '🧪 Item', guard: '🛡 Guard' }
const ENEMY_RULES: MacroTargetRule[] = ['focus', 'lowest-hp-enemy', 'highest-hp-enemy']
const ALLY_RULES: MacroTargetRule[] = ['weakest-ally', 'self']

const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export function createMacroMenuCard(deps: MacroCardDeps): MenuCard {
  let macroIndex = 0
  let cursor = 0
  let el: HTMLDivElement | null = null

  const members = (): MemberId[] => deps.roster.getMemberIds(false)
  const memberName = (m: MemberId) => (m === 'player' ? 'You' : ALLY_DEFS[m].name)
  const memberColor = (m: MemberId) => (m === 'player' ? PLAYER_COLOR : ALLY_DEFS[m].color)
  const memberMaxEP = (m: MemberId) => (m === 'player' ? deps.abilities.getMaxEP() : ALLY_DEFS[m].stats.maxEP)

  const entryOf = (m: MemberId): MacroEntry => getMacro(macroIndex).entries[m] ?? DEFAULT_ENTRY

  const abilityOptions = (m: MemberId): string[] => {
    if (m === 'player') return deps.abilities.getAvailable('battle').map(d => d.id)
    return ALLY_DEFS[m].abilities.filter(id => !!deps.abilities.getDefinition(id)?.battle)
  }
  const itemOptions = (): string[] =>
    deps.items.getInventory().filter(s => s.item.usableIn === 'battle' || s.item.usableIn === 'any').map(s => s.item.id)

  const refOptions = (m: MemberId, kind: MacroActionKind): string[] =>
    kind === 'ability' ? abilityOptions(m) : kind === 'item' ? itemOptions() : []

  const ruleOptions = (entry: MacroEntry): MacroTargetRule[] => {
    if (entry.kind === 'guard') return []
    if (entry.kind === 'item') return ALLY_RULES
    if (entry.kind === 'ability') {
      const t = entry.ref ? deps.abilities.getDefinition(entry.ref)?.battle?.target : undefined
      if (t === 'enemy') return ENEMY_RULES
      if (t === 'ally') return ALLY_RULES
      return []
    }
    return ENEMY_RULES
  }

  const buildRows = (): Row[] => {
    const rows: Row[] = [{ kind: 'macro' }, { kind: 'name' }]
    for (const m of members()) {
      rows.push({ kind: 'do', member: m })
      const e = entryOf(m)
      if (e.kind === 'ability' || e.kind === 'item') rows.push({ kind: 'with', member: m })
      if (ruleOptions(e).length > 0) rows.push({ kind: 'target', member: m })
    }
    return rows
  }

  const describeRef = (kind: MacroActionKind, ref?: string): { label: string; warn: string } => {
    if (!ref) return { label: '— choose —', warn: '' }
    if (kind === 'ability') {
      const d = deps.abilities.getDefinition(ref)
      return d ? { label: `${d.icon} ${d.name} · ${d.cost} EP`, warn: '' } : { label: ref, warn: '' }
    }
    const d = deps.items.getDefinition(ref)
    const owned = deps.items.findSlot(ref)?.quantity ?? 0
    return d ? { label: `${d.icon} ${d.name} x${owned}`, warn: owned ? '' : 'none left — falls back to Attack' } : { label: ref, warn: '' }
  }

  const render = (): string => {
    const rows = buildRows()
    if (cursor >= rows.length) cursor = rows.length - 1
    const macro = getMacro(macroIndex)
    const rowHtml = rows.map((row, i) => {
      const sel = i === cursor
      const base = `data-row="${i}" data-selected="${sel ? 1 : 0}" style="display:flex;align-items:center;gap:8px;padding:6px 6px;border-radius:6px;` +
        `background:${sel ? 'rgba(255,216,102,0.12)' : 'transparent'};border-bottom:1px solid rgba(255,255,255,0.08);min-height:38px;cursor:pointer;touch-action:manipulation;"`
      const label = (t: string) => `<span style="width:56px;font-size:10px;color:#888;letter-spacing:1px;flex:0 0 auto;">${t}</span>`
      const value = (t: string, warn = '') =>
        `<span style="flex:1;min-width:0;font-size:13px;color:#eee;">${esc(t)}${warn ? `<span style="display:block;font-size:10px;color:#e8a25c;">⚠ ${esc(warn)}</span>` : ''}</span>`
      switch (row.kind) {
        case 'macro':
          return `<div ${base}>${label('MACRO')}` + getMacros().map((m, mi) =>
            `<span style="padding:3px 7px;border-radius:4px;font-size:12px;${mi === macroIndex ? 'background:#ffd866;color:#111;font-weight:bold;' : 'color:#999;border:1px solid #444;'}">${mi + 1}</span>`).join('') + '</div>'
        case 'name':
          return `<div ${base}>${label('NAME')}${value(`🎛 ${macro.name}`)}</div>`
        case 'do': {
          const e = entryOf(row.member)
          const head = `<span style="display:flex;align-items:center;gap:5px;width:56px;flex:0 0 auto;font-size:11px;color:#ddd;">` +
            `<span style="width:8px;height:8px;border-radius:50%;background:${memberColor(row.member)};"></span>${esc(memberName(row.member))}</span>`
          return `<div ${base}>${head}${value(KIND_LABEL[e.kind])}</div>`
        }
        case 'with': {
          const e = entryOf(row.member)
          const d = describeRef(e.kind, e.ref)
          let warn = d.warn
          if (e.kind === 'ability' && e.ref) {
            const cost = deps.abilities.getDefinition(e.ref)?.cost ?? 0
            if (cost > memberMaxEP(row.member)) warn = `costs more than ${memberName(row.member)}'s max EP`
          }
          return `<div ${base}>${label('  WITH')}${value(d.label, warn)}</div>`
        }
        case 'target':
          return `<div ${base}>${label('  TARGET')}${value(TARGET_RULE_LABEL[entryOf(row.member).target])}</div>`
      }
    })
    const note = '<div style="font-size:11px;color:#888;letter-spacing:1px;margin:2px 0 6px;">One round of commands for the party · battle: AUT › Macros repeats it every round</div>'
    return note + rowHtml.slice(0, 2).join('') +
      '<div data-macro-scroll style="position:relative;overflow-y:auto;overflow-x:hidden;' +
        'max-height:max(132px,calc(100vh - 340px));max-height:max(132px,calc(100dvh - 340px));' +
        '-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;' +
        'border:1px solid rgba(255,255,255,0.06);border-radius:8px;margin-top:4px;">' +
        rowHtml.slice(2).join('') +
      '</div>'
  }

  /** Keep the highlight inside the scroll list (top/bottom edge), fixed rows reset it. */
  const pinHighlight = (scroller: HTMLElement) => {
    if (cursor < 2) { scroller.scrollTop = 0; return }
    const sel = scroller.querySelector<HTMLElement>('[data-selected="1"]')
    if (!sel) return
    const top = sel.offsetTop
    const bottom = top + sel.offsetHeight
    if (top < scroller.scrollTop) scroller.scrollTop = top
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight
  }

  const rerender = () => {
    if (!el) return
    const prev = el.querySelector<HTMLElement>('[data-macro-scroll]')?.scrollTop ?? 0
    el.innerHTML = render()
    const scroller = el.querySelector<HTMLElement>('[data-macro-scroll]')
    if (scroller) { scroller.scrollTop = prev; pinHighlight(scroller) }
    mount(el)
  }

  const cycle = <T,>(list: T[], current: T | undefined): T => {
    const i = current === undefined ? -1 : list.indexOf(current)
    return list[(i + 1) % list.length]
  }

  const activate = (index: number) => {
    const row = buildRows()[index]
    if (!row) return
    cursor = index
    switch (row.kind) {
      case 'macro':
        macroIndex = (macroIndex + 1) % MAX_MACROS
        break
      case 'name':
        setMacroName(macroIndex, cycle(MACRO_NAMES, getMacro(macroIndex).name))
        break
      case 'do': {
        const e = entryOf(row.member)
        const kind = cycle(KINDS, e.kind)
        const refs = refOptions(row.member, kind)
        const next: MacroEntry = { kind, ref: refs[0], target: 'focus' }
        const rules = ruleOptions(next)
        next.target = rules[0] ?? 'self'
        if (kind === 'attack') setMacroEntry(macroIndex, row.member, null) // default entry
        else setMacroEntry(macroIndex, row.member, next)
        break
      }
      case 'with': {
        const e = entryOf(row.member)
        const refs = refOptions(row.member, e.kind)
        if (!refs.length) { deps.playSfx?.('dud'); rerender(); return }
        const ref = cycle(refs, e.ref)
        const next: MacroEntry = { ...e, ref }
        const rules = ruleOptions(next)
        if (!rules.includes(next.target)) next.target = rules[0] ?? 'self'
        setMacroEntry(macroIndex, row.member, next)
        break
      }
      case 'target': {
        const e = entryOf(row.member)
        const rules = ruleOptions(e)
        if (!rules.length) { deps.playSfx?.('dud'); rerender(); return }
        setMacroEntry(macroIndex, row.member, { ...e, target: cycle(rules, e.target) })
        break
      }
    }
    deps.playSfx?.('click')
    rerender()
  }

  const mount = (cardEl: HTMLDivElement) => {
    const first = el !== cardEl
    el = cardEl
    if (first) {
      const scroller = cardEl.querySelector<HTMLElement>('[data-macro-scroll]')
      if (scroller) pinHighlight(scroller)
    }
    cardEl.querySelectorAll<HTMLElement>('[data-row]').forEach(rowEl => {
      bindMenuTap(rowEl, () => activate(Number(rowEl.dataset.row)))
    })
  }

  return {
    id: 'macro',
    title: 'MACRO',
    build: () => render(),
    onMount: cardEl => mount(cardEl),
    onNavigate: dir => {
      const rows = buildRows()
      cursor = (cursor + dir + rows.length) % rows.length
      rerender()
      return true
    },
    onConfirm: () => {
      activate(cursor)
      return true
    },
  }
}
