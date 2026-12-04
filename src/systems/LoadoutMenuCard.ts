/**
 * LOADOUT card for the Deep Menu (I / gamepad Y / ≡).
 *
 * Chooses what appears in each menu:
 *   FIELD  loadout → Quick Menu (J / gamepad X / ⚡) rings
 *   BATTLE loadout → ITM / ABL rings opened from the battle action bar
 * and which weapon is equipped (melee weapons dash in; ranged weapons fire in place).
 *
 * Rows (▲▼ to move, confirm to act):
 *   LOOP     — Field ⇄ Battle
 *   LIST     — Items → Abilities → Equip
 *   entries  — confirm switches an entry on/off (★), max 8 per ring
 *   ⇅ ORDER  — reorder mode: confirm grabs an entry, ▲▼ moves it, confirm drops it
 * Touch: tap a row; ▲ ▼ buttons reorder directly.
 */
import { type MenuCard, bindMenuTap } from './MenuSystem'
import type { InventoryDisplay } from './InventoryDisplay'
import type { ItemSystem } from './ItemSystem'
import {
  type LoadoutContext, type LoadoutTier, MAX_LOADOUT_SLOTS,
  getLoadoutEntries, moveLoadoutEntry, toggleLoadoutEntry,
} from './LoadoutConfig'

type ListKind = LoadoutTier | 'equip'

type Row =
  | { kind: 'loop' }
  | { kind: 'list' }
  | { kind: 'entry'; id: string; label: string; enabled: boolean; sub: string }
  | { kind: 'order' }

export interface LoadoutCardDeps {
  inventory: InventoryDisplay
  items: ItemSystem
  playSfx?: (id: 'click' | 'confirm' | 'dud') => void
}

const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export function createLoadoutMenuCard(deps: LoadoutCardDeps): MenuCard {
  let ctx: LoadoutContext = 'field'
  let list: ListKind = 'items'
  let cursor = 0
  let reorder = false
  let grabbed: string | null = null
  let el: HTMLDivElement | null = null

  const available = (tier: LoadoutTier) => deps.inventory.getAvailableIds(ctx, tier)

  const describeAbility = (id: string) => {
    const a = deps.inventory.getAbilitySource()?.list(ctx).find(x => x.id === id)
    return a ? { label: `${a.icon} ${a.name}`, sub: `${a.cost} EP` } : { label: id, sub: '' }
  }

  const buildRows = (): Row[] => {
    const rows: Row[] = [{ kind: 'loop' }, { kind: 'list' }]
    if (list === 'equip') {
      for (const def of deps.items.getOwnedEquipment('Weapon')) {
        const data = deps.items.getEquipmentData(def.id)
        const range = data?.range === 'ranged' ? 'Ranged · fires in place' : 'Melee · dashes in'
        rows.push({ kind: 'entry', id: def.id, label: `${def.icon} ${def.name}`, enabled: deps.items.isEquipped(def.id), sub: `${range} · ATK +${data?.statMods.attack ?? 0}` })
      }
      return rows
    }
    for (const e of getLoadoutEntries(ctx, list, available(list))) {
      if (list === 'items') {
        const def = deps.items.getDefinition(e.id)
        const qty = deps.items.findSlot(e.id)?.quantity ?? 0
        rows.push({ kind: 'entry', id: e.id, label: def ? `${def.icon} ${def.name}` : e.id, enabled: e.enabled, sub: qty > 1 ? `x${qty}` : '' })
      } else {
        const d = describeAbility(e.id)
        rows.push({ kind: 'entry', id: e.id, label: d.label, enabled: e.enabled, sub: d.sub })
      }
    }
    rows.push({ kind: 'order' })
    return rows
  }

  const enabledCount = (rows: Row[]) => rows.filter(r => r.kind === 'entry' && r.enabled).length

  const render = (): string => {
    const rows = buildRows()
    if (cursor >= rows.length) cursor = rows.length - 1
    const rowHtml = rows.map((row, i) => {
      const sel = i === cursor
      const bg = sel ? (grabbed && row.kind === 'entry' && row.id === grabbed ? 'rgba(255,216,102,0.28)' : 'rgba(255,216,102,0.12)') : 'transparent'
      const base = `data-row="${i}" data-selected="${sel ? 1 : 0}" style="display:flex;align-items:center;gap:8px;padding:6px 6px;border-radius:6px;background:${bg};` +
        'border-bottom:1px solid rgba(255,255,255,0.08);min-height:40px;cursor:pointer;touch-action:manipulation;"'
      const seg = (label: string, on: boolean) =>
        `<span style="padding:3px 8px;border-radius:4px;font-size:12px;letter-spacing:1px;${on ? 'background:#ffd866;color:#111;font-weight:bold;' : 'color:#999;border:1px solid #444;'}">${label}</span>`
      switch (row.kind) {
        case 'loop':
          return `<div ${base}><span style="width:52px;font-size:10px;color:#888;letter-spacing:1px;">LOOP</span>` +
            seg('⚡ FIELD', ctx === 'field') + seg('⚔ BATTLE', ctx === 'battle') + '</div>'
        case 'list':
          return `<div ${base}><span style="width:52px;font-size:10px;color:#888;letter-spacing:1px;">LIST</span>` +
            seg('ITEMS', list === 'items') + seg('ABILITIES', list === 'abilities') + seg('EQUIP', list === 'equip') + '</div>'
        case 'order':
          return `<div ${base}><span style="flex:1;font-size:12px;letter-spacing:1px;color:${reorder ? '#ffd866' : '#bbb'};">⇅ ORDER${reorder ? ' — ON' : ''}</span></div>`
        case 'entry': {
          const mark = list === 'equip' ? (row.enabled ? '◉' : '○') : (row.enabled ? '★' : '☆')
          const arrows = list === 'equip' ? '' :
            `<button data-move="${esc(row.id)}" data-dir="-1" style="background:none;border:1px solid #555;color:#ffd866;border-radius:4px;width:36px;height:36px;touch-action:manipulation;">▲</button>` +
            `<button data-move="${esc(row.id)}" data-dir="1" style="background:none;border:1px solid #555;color:#ffd866;border-radius:4px;width:36px;height:36px;touch-action:manipulation;">▼</button>`
          return `<div ${base}><span style="width:18px;color:${row.enabled ? '#ffd866' : '#555'};">${mark}</span>` +
            `<span style="flex:1;min-width:0;"><span style="font-size:13px;color:${row.enabled ? '#eee' : '#888'};">${esc(row.label)}</span>` +
            (row.sub ? `<span style="font-size:10px;color:#888;margin-left:6px;">${esc(row.sub)}</span>` : '') + '</span>' +
            arrows + '</div>'
        }
      }
    })
    const count = list === 'equip' ? '' :
      `<div style="font-size:11px;color:#888;letter-spacing:1px;margin:2px 0 6px;">${ctx === 'field' ? 'Quick Menu' : 'Battle'} ${list} · ${enabledCount(rows)}/${MAX_LOADOUT_SLOTS}</div>`
    const empty = rows.length <= 3 && list !== 'equip' ? '<div style="font-size:12px;color:#777;padding:8px 4px;">Nothing available yet.</div>' : ''
    // LOOP + LIST stay fixed at the top; entries + ⇅ ORDER scroll in their own list.
    return count + rowHtml.slice(0, 2).join('') +
      '<div data-loadout-scroll style="position:relative;overflow-y:auto;overflow-x:hidden;' +
        'max-height:max(132px,calc(100vh - 340px));max-height:max(132px,calc(100dvh - 340px));' +
        '-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y;' +
        'border:1px solid rgba(255,255,255,0.06);border-radius:8px;margin-top:4px;">' +
        rowHtml.slice(2).join('') + empty +
      '</div>'
  }

  /**
   * Keep the highlight on screen: the list scrolls so the highlighted row sits
   * at the bottom edge when moving down past it, or the top edge when moving
   * up — the highlight itself never leaves the visible list. On LOOP / LIST
   * (fixed rows) the list returns to its top.
   */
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
    // innerHTML replaces the scroll list — carry its position over, then pin.
    const prevScroll = el.querySelector<HTMLElement>('[data-loadout-scroll]')?.scrollTop ?? 0
    el.innerHTML = render()
    const scroller = el.querySelector<HTMLElement>('[data-loadout-scroll]')
    if (scroller) {
      scroller.scrollTop = prevScroll
      pinHighlight(scroller)
    }
    mount(el)
  }

  const activate = (index: number) => {
    const rows = buildRows()
    const row = rows[index]
    if (!row) return
    cursor = index
    switch (row.kind) {
      case 'loop':
        ctx = ctx === 'field' ? 'battle' : 'field'
        grabbed = null
        deps.playSfx?.('click')
        break
      case 'list':
        list = list === 'items' ? 'abilities' : list === 'abilities' ? 'equip' : 'items'
        grabbed = null
        reorder = false
        deps.playSfx?.('click')
        break
      case 'order':
        reorder = !reorder
        grabbed = null
        deps.playSfx?.('click')
        break
      case 'entry':
        if (list === 'equip') {
          deps.playSfx?.(deps.items.toggleEquip(row.id) ? 'confirm' : 'dud')
        } else if (reorder) {
          grabbed = grabbed === row.id ? null : row.id
          deps.playSfx?.('click')
        } else {
          deps.playSfx?.(toggleLoadoutEntry(ctx, list, row.id, available(list)) ? 'confirm' : 'dud')
        }
        break
    }
    rerender()
  }

  const mount = (cardEl: HTMLDivElement) => {
    const first = el !== cardEl
    el = cardEl
    if (first) {
      const scroller = cardEl.querySelector<HTMLElement>('[data-loadout-scroll]')
      if (scroller) pinHighlight(scroller)
    }
    cardEl.querySelectorAll<HTMLElement>('[data-row]').forEach(rowEl => {
      bindMenuTap(rowEl, ev => {
        if ((ev.target as HTMLElement).closest('[data-move]')) return
        activate(Number(rowEl.dataset.row))
      })
    })
    cardEl.querySelectorAll<HTMLButtonElement>('[data-move]').forEach(btn => {
      bindMenuTap(btn, () => {
        if (list === 'equip') return
        const ok = moveLoadoutEntry(ctx, list, btn.dataset.move!, btn.dataset.dir === '-1' ? -1 : 1, available(list))
        deps.playSfx?.(ok ? 'click' : 'dud')
        rerender()
      })
    })
  }

  return {
    id: 'loadout',
    title: 'LOADOUT',
    build: () => render(),
    onMount: cardEl => mount(cardEl),
    onNavigate: dir => {
      const rows = buildRows()
      if (grabbed && list !== 'equip') {
        const row = rows[cursor]
        if (row?.kind === 'entry' && moveLoadoutEntry(ctx, list, grabbed, dir > 0 ? 1 : -1, available(list))) {
          cursor = Math.max(2, Math.min(rows.length - 2, cursor + (dir > 0 ? 1 : -1)))
        }
      } else {
        cursor = (cursor + dir + rows.length) % rows.length
      }
      rerender()
      return true
    },
    onConfirm: () => {
      activate(cursor)
      return true
    },
  }
}
