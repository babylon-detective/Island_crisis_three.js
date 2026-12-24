/** Wind: slicing gusts → a funnel closes around the target → it collapses three times. */
import type { SpellContext, SpellEffectDef } from './SpellTypes'
import type { SpellKit } from './SpellKit'

const colors = { color: 0x8fe8c4, color2: 0xffffff }

const blade = (size: number, roll: number) => (kit: SpellKit, c: SpellContext) =>
  [kit.blade(c.hands, c.chest, colors, 0.42, size, roll)]
const funnel = (duration: number, size: number) => (kit: SpellKit, c: SpellContext) => [
  kit.funnel(c.ground, colors, duration, [2.1 * size, 0.7 * size], 2.7 * size),
  kit.funnel(c.ground, colors, duration, [1.3 * size, 0.4 * size], 3.1 * size),
]
const collapse = (size: number) => (kit: SpellKit, c: SpellContext) => [
  kit.burst(c.chest, colors, 0.4, 1.1 * size),
  kit.ring(c.ground, colors, 0.55, 2.4 * size),
]

export const wind: SpellEffectDef = {
  family: 'wind',
  colors,
  hitAt: [0.55, 1.6, 2.6],
  endAt: [0.95, 2.15, 3.15],
  layers: [
    { level: 1, at: 0, play: blade(1.5, 0.35) },
    { level: 1, at: 0.12, play: blade(1.8, -0.5) },
    { level: 1, at: 0.24, play: blade(2.1, 0.1) },
    { level: 1, at: 0.4, play: (kit, c) => [kit.ring(c.ground, colors, 0.5, 1.6)] },
    { level: 2, at: 0.6, play: funnel(1.0, 1) },
    { level: 2, at: 1.6, play: collapse(1) },
    { level: 3, at: 1.6, play: funnel(0.5, 1.15) },
    { level: 3, at: 2.1, play: collapse(1.2) },
    { level: 3, at: 2.1, play: funnel(0.5, 1.35) },
    { level: 3, at: 2.6, play: collapse(1.6) },
  ],
}
