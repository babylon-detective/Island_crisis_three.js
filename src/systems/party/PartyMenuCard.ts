/**
 * PARTY card for the Deep Menu (I / gamepad Y / ≡).
 *
 * One member at a time, rotated with a live 3D turntable:
 *   MEMBER  ◀ ▶  — confirm (or tap a member chip) cycles through the party
 *   LEAD         — this member leads in the field (body swap, field kit)
 *   FOLLOW/WAIT  — allies only: travel with you or wait here
 * Below: HP / EP, ATK / DEF / SPD, role, battle abilities and field kit.
 * Turn the model: drag it, Q / E, or the gamepad right stick.
 */
import * as THREE from 'three'
import { type MenuCard, bindMenuTap } from '../MenuSystem'
import type { AbilitySystem } from '../abilities/AbilitySystem'
import {
  type PartyRoster, type MemberId, ALLY_DEFS, PLAYER_COMBAT, memberName, memberColor,
} from './PartyRoster'
import { PartyTurntable, type TurntableModelSource } from './PartyTurntable'

export interface PartyCardDeps {
  roster: PartyRoster
  abilities: AbilitySystem
  getPlayerHP(): { hp: number; max: number }
  getPlayerLevel(): number
  createModel(look: string | null): THREE.Object3D | null
  getIdleClip(): THREE.AnimationClip | null
  /** LEAD row — goes through LeaderSwap (field-only gate). */
  setLeader(id: MemberId): boolean
  playSfx?(id: 'click' | 'confirm' | 'dud'): void
}

type Row = 'member' | 'lead' | 'follow'

const ELEMENT_CSS: Record<string, string> = { earth: '#c9a46a', water: '#6fb7ff', fire: '#ff8a5c', wind: '#9be8c4', neutral: '#e6e6e6' }

const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export function createPartyMenuCard(deps: PartyCardDeps): MenuCard {
  let viewed: MemberId = 'player'
  let cursor = 0
  let el: HTMLDivElement | null = null
  let turntable: PartyTurntable | null = null

  const members = (): MemberId[] => deps.roster.getMemberIds(false)
  const rows = (): Row[] => (viewed === 'player' ? ['member', 'lead'] : ['member', 'lead', 'follow'])
  const source: TurntableModelSource = { createModel: l => deps.createModel(l), getIdleClip: () => deps.getIdleClip() }
  const lookOf = (m: MemberId) => (m === 'player' ? null : ALLY_DEFS[m].npcClass)

  const bar = (v: number, max: number, color: string) => {
    const pct = Math.max(0, Math.min(100, (v / Math.max(1, max)) * 100))
    return `<div style="height:6px;border-radius:3px;background:rgba(255,255,255,0.1);overflow:hidden;margin-top:2px;">` +
      `<div style="width:${pct}%;height:100%;background:${color};"></div></div>`
  }

  const abilityList = (ids: string[], context: 'battle' | 'field') => ids.map(id => {
    const d = deps.abilities.getDefinition(id)
    if (!d) return ''
    const summary = context === 'field' ? d.field?.summary : d.battle ? deps.abilities.describeFor(d, 'battle') : ''
    return `<div style="display:flex;gap:6px;align-items:flex-start;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.05);">` +
      `<span style="flex:0 0 auto;width:18px;text-align:center;">${d.icon}</span>` +
      `<span style="flex:1;min-width:0;"><span style="color:${ELEMENT_CSS[d.element] ?? '#eee'};font-size:12px;">${esc(d.name)}</span>` +
      `<span style="color:#888;font-size:10px;"> · ${d.cost} EP</span>` +
      (summary ? `<span style="display:block;color:#aaa;font-size:10px;line-height:1.3;">${esc(summary)}</span>` : '') +
      `</span></div>`
  }).join('')

  const render = (): string => {
    const list = members()
    if (!list.includes(viewed)) viewed = 'player'
    const r = rows()
    if (cursor >= r.length) cursor = r.length - 1
    const roster = deps.roster
    const leader = roster.getLeader()
    const color = memberColor(viewed)

    // Stats
    let hp: number, maxHp: number, ep: number, maxEp: number, atk: number, def: number, spd: number, role: string
    let battle: string[], field: string[]
    if (viewed === 'player') {
      const p = deps.getPlayerHP()
      hp = p.hp; maxHp = p.max
      ep = deps.abilities.getEP(); maxEp = deps.abilities.getMaxEP()
      ;({ atk, def, spd } = PLAYER_COMBAT)
      role = `Leader of the journey · Lv ${deps.getPlayerLevel()}`
      battle = deps.abilities.getAvailable('battle').map(d => d.id).slice(0, 8)
      const fieldIds = deps.abilities.getAllDefinitions().filter(d => d.field && deps.abilities.isLearned(d.id) && !deps.abilities.fieldVerbOwner(d.id)).map(d => d.id)
      field = fieldIds.slice(0, 8)
    } else {
      const a = ALLY_DEFS[viewed]
      hp = roster.getHP(viewed); maxHp = a.stats.maxHP
      ep = Math.floor(roster.getEP(viewed)); maxEp = a.stats.maxEP
      ;({ atk, def, spd } = a.stats)
      role = a.role
      battle = a.abilities
      field = a.fieldAbilities
    }
    const down = hp <= 0
    const status = viewed !== 'player' && !roster.isFollowing(viewed) ? 'WAITING' : down ? 'FALLEN' : leader === viewed ? 'LEADING' : ''

    const chips = list.map(m =>
      `<span data-member="${m}" style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-radius:12px;cursor:pointer;touch-action:manipulation;font-size:11px;` +
      `${m === viewed ? `background:${memberColor(m)};color:#111;font-weight:bold;` : 'border:1px solid #444;color:#ccc;'}">` +
      `${m === leader ? '★' : ''}${esc(memberName(m))}</span>`).join('')

    const rowHtml = r.map((row, i) => {
      const sel = i === cursor
      const base = `data-row="${i}" data-selected="${sel ? 1 : 0}" style="display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:6px;cursor:pointer;touch-action:manipulation;min-height:36px;` +
        `background:${sel ? 'rgba(255,216,102,0.14)' : 'transparent'};border-bottom:1px solid rgba(255,255,255,0.08);"`
      const label = (t: string) => `<span style="width:62px;font-size:10px;color:#888;letter-spacing:1px;">${t}</span>`
      const val = (t: string, dim = false) => `<span style="flex:1;font-size:13px;color:${dim ? '#777' : '#eee'};">${t}</span>`
      if (row === 'member') return `<div ${base}>${label('MEMBER')}${val(`◀ ${esc(memberName(viewed))} ▶ <span style="color:#888;font-size:11px;">(${list.indexOf(viewed) + 1}/${list.length})</span>`)}</div>`
      if (row === 'lead') {
        const can = roster.canLead(viewed)
        return `<div ${base}>${label('LEAD')}${val(leader === viewed ? '★ Leading the party' : can ? 'Take the lead' : down ? 'Fallen — can\'t lead' : 'Must be travelling with you', !can && leader !== viewed)}</div>`
      }
      const following = viewed !== 'player' && roster.isFollowing(viewed)
      return `<div ${base}>${label('TRAVEL')}${val(following ? 'Following you · tap to wait here' : 'Waiting · tap to call back')}</div>`
    }).join('')

    return `<div data-party-card style="display:flex;flex-direction:column;gap:8px;">` +
      `<div style="display:flex;flex-wrap:wrap;gap:6px;">${chips}</div>` +
      `<div style="display:flex;gap:10px;align-items:stretch;">` +
        `<div data-turntable-box style="position:relative;flex:0 0 auto;width:min(150px,38vw);height:200px;border-radius:10px;` +
          `background:radial-gradient(ellipse at 50% 80%, ${color}33, rgba(0,0,0,0.25) 70%);border:1px solid rgba(255,255,255,0.1);">` +
          `<canvas data-turntable style="width:100%;height:100%;display:block;border-radius:10px;cursor:grab;"></canvas>` +
          (status ? `<span style="position:absolute;top:6px;left:6px;font-size:9px;letter-spacing:1px;padding:2px 6px;border-radius:8px;background:${down ? '#a33' : '#222c'};color:#fff;">${status}</span>` : '') +
          `<span style="position:absolute;bottom:4px;left:0;right:0;text-align:center;font-size:9px;color:#888;">⟲ drag · Q / E</span>` +
        `</div>` +
        `<div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;font-size:12px;">` +
          `<div style="font-size:16px;font-weight:bold;color:${color};">${esc(viewed === 'player' ? 'You' : ALLY_DEFS[viewed].name)}</div>` +
          `<div style="color:#aaa;font-size:11px;">${esc(role)}</div>` +
          `<div>HP ${hp}/${maxHp}${bar(hp, maxHp, down ? '#a33' : '#5ad36a')}</div>` +
          `<div>EP ${ep}/${maxEp}${bar(ep, maxEp, '#5aa8ff')}</div>` +
          `<div style="display:flex;gap:10px;color:#ddd;"><span>ATK <b>${atk}</b></span><span>DEF <b>${def}</b></span><span>SPD <b>${spd}</b></span></div>` +
        `</div>` +
      `</div>` +
      `<div>${rowHtml}</div>` +
      `<div style="font-size:10px;color:#888;letter-spacing:2px;margin-top:4px;">BATTLE ABILITIES</div>` +
      `<div>${abilityList(battle, 'battle') || '<span style="color:#666;font-size:11px;">—</span>'}</div>` +
      `<div style="font-size:10px;color:#888;letter-spacing:2px;margin-top:4px;">FIELD KIT ${viewed === 'player' ? '' : '<span style="color:#ffd866;">· only ' + esc(memberName(viewed)) + '</span>'}</div>` +
      `<div>${abilityList(field, 'field') || '<span style="color:#666;font-size:11px;">—</span>'}</div>` +
    `</div>`
  }

  const cycleMember = (dir: 1 | -1) => {
    const list = members()
    const i = Math.max(0, list.indexOf(viewed))
    viewed = list[(i + dir + list.length) % list.length]
  }

  const rerender = () => {
    if (!el) return
    el.innerHTML = render()
    mount(el)
  }

  const activate = (index: number) => {
    cursor = index
    const row = rows()[index]
    if (row === 'member') { cycleMember(1); deps.playSfx?.('click') }
    else if (row === 'lead') {
      if (deps.roster.getLeader() === viewed) deps.playSfx?.('dud')
      else if (deps.setLeader(viewed)) deps.playSfx?.('confirm')
      else deps.playSfx?.('dud')
    } else if (row === 'follow' && viewed !== 'player') {
      deps.roster.setFollowing(viewed, !deps.roster.isFollowing(viewed))
      deps.playSfx?.('click')
    }
    rerender()
  }

  const mount = (cardEl: HTMLDivElement) => {
    el = cardEl
    const canvas = cardEl.querySelector<HTMLCanvasElement>('[data-turntable]')
    // Wide Deep Menu: the centre stage shows the viewed member instead
    const wide = !!cardEl.closest('[data-menu-wide]')
    if (wide) {
      turntable?.dispose()
      turntable = null
      cardEl.querySelector<HTMLElement>('[data-turntable-box]')?.style.setProperty('display', 'none')
    } else if (canvas) {
      turntable?.dispose()
      turntable = new PartyTurntable(canvas, source, lookOf(viewed), memberColor(viewed))
    }
    cardEl.querySelectorAll<HTMLElement>('[data-row]').forEach(rowEl => {
      bindMenuTap(rowEl, () => activate(Number(rowEl.dataset.row)))
    })
    cardEl.querySelectorAll<HTMLElement>('[data-member]').forEach(chip => {
      bindMenuTap(chip, () => { viewed = chip.dataset.member as MemberId; cursor = 0; deps.playSfx?.('click'); rerender() })
    })
  }

  return {
    id: 'party',
    title: 'PARTY',
    build: () => render(),
    onMount: cardEl => mount(cardEl),
    onNavigate: dir => {
      const r = rows()
      cursor = (cursor + dir + r.length) % r.length
      rerender()
      return true
    },
    onConfirm: () => {
      activate(cursor)
      return true
    },
    // Wide Deep Menu stage: the member viewed here while this card is focused, else the leader
    stageSubject: focused => {
      const m: MemberId = focused && members().includes(viewed) ? viewed : deps.roster.getLeader()
      return { key: m, look: lookOf(m), color: memberColor(m) }
    },
  }
}
