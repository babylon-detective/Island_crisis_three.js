/**
 * AbilityVFXTable — maps every ability to a VFX recipe built from the shared
 * archetypes in VFXSystem. A default recipe is derived from the ability's
 * element and effects, so every catalog entry has an effect; OVERRIDES give
 * individual verbs a signature look.
 */
import type { AbilityDefinition, Element } from '../abilities/AbilityTypes'
import type { VFXColors } from './VFXSystem'
import type { SpellRef } from './spells/SpellTypes'
import { SPELL_EFFECTS } from './spells/SpellEffects'

/** How the effect travels from the caster to the target. */
export type VFXDelivery = 'projectile' | 'beam' | 'area' | 'self' | 'melee'
/** What plays where it lands. */
export type VFXImpact = 'burst' | 'heal' | 'ring'

export interface AbilityVFXRecipe {
  delivery: VFXDelivery
  impact: VFXImpact
  colors: VFXColors
  /** Size multiplier for aura / impact. */
  scale: number
  /** Layered elemental effect: replaces delivery + impact and sets the hit timing. */
  spell?: SpellRef
}

/**
 * Abilities that play a layered spell effect. Levels no ability uses yet
 * (thunder / frost / tremor 3, wind / growth 2–3) are previewable in the debug editor.
 */
export const ABILITY_SPELLS: Record<string, SpellRef> = {
  fire:      { family: 'fire', level: 1 },
  flare:     { family: 'fire', level: 2 },
  supernova: { family: 'fire', level: 3 },
  spark:     { family: 'thunder', level: 1 },
  plasma:    { family: 'thunder', level: 2 },
  whirlwind: { family: 'wind', level: 1 },
  frost:     { family: 'frost', level: 1 },
  ice:       { family: 'frost', level: 1 },
  'ice-2':   { family: 'frost', level: 2 },
  tremor:    { family: 'tremor', level: 1 },
  quake:     { family: 'tremor', level: 1 },
  'quake-2': { family: 'tremor', level: 2 },
  growth:    { family: 'growth', level: 1 },
}

export const ELEMENT_VFX_COLORS: Record<Element, VFXColors> = {
  fire:    { color: 0xff5a1f, color2: 0xffe08a },
  water:   { color: 0x3fb4ff, color2: 0xe6fbff },
  earth:   { color: 0x9fd14a, color2: 0xf2d38a },
  wind:    { color: 0x9ff2c8, color2: 0xffffff },
  neutral: { color: 0xb59cff, color2: 0xffffff },
}

const HEAL_COLORS: VFXColors = { color: 0x5dff9a, color2: 0xfffbe0 }

/** Signature looks for individual verbs (merged over the derived default). */
const OVERRIDES: Record<string, Partial<AbilityVFXRecipe>> = {
  blaze:       { delivery: 'projectile', impact: 'burst', scale: 1.3 },
  halt:        { delivery: 'beam', impact: 'burst' },
  sleep:       { delivery: 'beam', impact: 'heal', colors: { color: 0x9b8cff, color2: 0xe7e0ff } },
  'mind-read': { delivery: 'beam', impact: 'heal', colors: { color: 0xff9be8, color2: 0xffffff } },
  revive:      { delivery: 'self', impact: 'heal', colors: { color: 0xfff2a8, color2: 0xffffff }, scale: 1.3 },
}

export function getAbilityVFX(def: AbilityDefinition, loop: 'battle' | 'field'): AbilityVFXRecipe {
  const spell = ABILITY_SPELLS[def.id]
  if (spell) return { delivery: 'area', impact: 'burst', colors: SPELL_EFFECTS[spell.family].colors, scale: 1, spell }

  const base: AbilityVFXRecipe = {
    delivery: 'projectile', impact: 'burst', colors: ELEMENT_VFX_COLORS[def.element], scale: 1,
  }

  if (loop === 'battle' && def.battle) {
    const fx = def.battle.effects
    const restorative = fx.some(e => e.kind === 'heal' || e.kind === 'revive' || e.kind === 'cure')
    const physical = fx.some(e => e.kind === 'damage' && e.physical)
    switch (def.battle.target) {
      case 'self': case 'ally': case 'all-allies': case 'fallen-ally':
        base.delivery = 'self'
        base.impact = restorative ? 'heal' : 'burst'
        if (restorative) base.colors = HEAL_COLORS
        break
      case 'all-enemies':
        base.delivery = 'area'
        base.impact = 'ring'
        break
      case 'enemy':
        base.delivery = physical ? 'melee' : fx.some(e => e.kind === 'drain' || e.kind === 'drain-ep') ? 'beam' : 'projectile'
        base.impact = 'burst'
        break
    }
  } else if (def.field) {
    switch (def.field.target) {
      case 'self':
        base.delivery = 'self'
        base.impact = 'heal'
        if (def.battle?.effects.some(e => e.kind === 'heal' || e.kind === 'revive' || e.kind === 'cure')) base.colors = HEAL_COLORS
        break
      case 'area':
        base.delivery = 'area'
        base.impact = 'ring'
        break
      case 'npc':
        base.delivery = 'beam'
        base.impact = 'heal'
        break
      case 'interactable':
        base.delivery = 'projectile'
        base.impact = 'burst'
        break
    }
  }

  const o = OVERRIDES[def.id]
  // Overrides describe the battle look; keep the field loop's self/area semantics intact.
  if (o) {
    const keepDelivery = loop === 'field' && (base.delivery === 'self' || base.delivery === 'area')
    const keepMelee = base.delivery === 'melee'
    return {
      ...base,
      ...o,
      delivery: keepDelivery || keepMelee ? base.delivery : (o.delivery ?? base.delivery),
      colors: o.colors ?? base.colors,
      scale: o.scale ?? base.scale,
    }
  }
  return base
}

/** True when the battle expression is a physical (dash-in) attack. */
export function isPhysicalAbility(def: AbilityDefinition | undefined): boolean {
  return !!def?.battle?.effects.some(e => e.kind === 'damage' && e.physical)
}
