/** Frost: ground frost and small crystals → an ice ring closes in → encased, then shattered. */
import type { SpellEffectDef } from './SpellTypes'
import { byLevel } from './SpellTypes'

const colors = { color: 0x6cc4f0, color2: 0xf2fdff }

export const frost: SpellEffectDef = {
  family: 'frost',
  colors,
  hitAt: [0.4, 1.3, 2.3],
  endAt: [1.3, 2.2, 3.05],
  layers: [
    { level: 1, at: 0, play: (kit, c) => [
      kit.decal('frost', c.ground, colors, c.remaining, byLevel(c.level, [1.5, 2.1, 2.7])),
      kit.ice(c.ground, colors, {
        count: 10, duration: c.remaining, radius: 0.75, height: [0.35, 0.8], width: [0.08, 0.15], tilt: [0.1, 0.5], stagger: 0.35,
      }),
    ] },
    { level: 1, at: 0.4, play: (kit, c) => [kit.burst(c.chest, colors, 0.4, 0.8)] },
    { level: 2, at: 0.5, play: (kit, c) => [
      kit.ice(c.ground, colors, {
        count: 14, duration: c.remaining, radius: 2.2, radiusTo: 0.95, closeTime: 0.8,
        height: [0.9, 1.6], width: [0.14, 0.24], tilt: [-0.35, -0.1], stagger: 0.25,
      }),
    ] },
    { level: 2, at: 1.3, play: (kit, c) => [kit.burst(c.chest, colors, 0.45, 1.2), kit.ring(c.ground, colors, 0.5, 2)] },
    { level: 3, at: 1.45, play: (kit, c) => [
      kit.ice(c.ground, colors, {
        count: 9, duration: c.remaining, radius: 0.35, height: [1.7, 2.6], width: [0.32, 0.5],
        tilt: [-0.05, 0.22], stagger: 0.3, shatterAt: 0.85, alpha: 0.55,
      }),
    ] },
    { level: 3, at: 2.3, play: (kit, c) => [kit.burst(c.chest, colors, 0.55, 2), kit.ring(c.ground, colors, 0.6, 3)] },
  ],
}
