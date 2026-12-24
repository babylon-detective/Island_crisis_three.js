/** Fire: flamethrower → flames circle, charge and implode → three implosions. */
import type { SpellContext, SpellEffectDef } from './SpellTypes'
import type { SpellKit } from './SpellKit'

const colors = { color: 0xff5a1f, color2: 0xffe9a0 }
const GATHER = 0.3

/** Flames are sucked in for GATHER seconds, then blow out. */
const gather = (size: number) => (kit: SpellKit, c: SpellContext) =>
  [kit.flame('gather', colors, { to: c.chest, duration: GATHER, radius: 1.9 * size, size: 0.55 * size })]
const blast = (size: number) => (kit: SpellKit, c: SpellContext) => [
  kit.burst(c.chest, colors, 0.45, 1.25 * size),
  kit.flame('burst', colors, { to: c.chest, duration: 0.55, radius: 1.7 * size, size: 0.7 * size }),
  kit.ring(c.ground, colors, 0.55, 2.1 * size),
]

export const fire: SpellEffectDef = {
  family: 'fire',
  colors,
  hitAt: [0.45, 1.75, 2.85],
  endAt: [1.05, 2.35, 3.45],
  layers: [
    { level: 1, at: 0, play: (kit, c) => [kit.flame('stream', colors, { from: c.hands, to: c.chest, duration: 1.0, radius: 0.6, size: 0.75, count: 90 })] },
    { level: 1, at: 0.45, play: (kit, c) => [kit.flame('burst', colors, { to: c.chest, duration: 0.5, radius: 0.9, size: 0.55 })] },
    { level: 2, at: 0.65, play: (kit, c) => [kit.flame('orbit', colors, { to: c.chest, duration: 0.95, radius: 1.6, size: 0.7, count: 90 })] },
    { level: 2, at: 1.75 - GATHER, play: gather(0.85) },
    { level: 2, at: 1.75, play: blast(0.85) },
    { level: 3, at: 2.3 - GATHER, play: gather(1.15) },
    { level: 3, at: 2.3, play: blast(1.15) },
    { level: 3, at: 2.85 - GATHER, play: gather(1.6) },
    { level: 3, at: 2.85, play: blast(1.6) },
  ],
}
