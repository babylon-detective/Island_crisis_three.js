/** Tremor: the ground under the target breaks into slabs that jolt; levels widen and roughen it. */
import type { SpellEffectDef } from './SpellTypes'
import { byLevel } from './SpellTypes'

/** color = broken sides, color2 = top surface. */
const colors = { color: 0x5a4030, color2: 0x8a7350 }

export const tremor: SpellEffectDef = {
  family: 'tremor',
  colors,
  hitAt: [0.4, 0.8, 1.3],
  endAt: [1.5, 2.1, 2.8],
  layers: [
    { level: 1, at: 0, play: (kit, c) => [
      kit.decal('cracks', c.ground, colors, c.remaining, byLevel(c.level, [2, 3.2, 4.6])),
      kit.slabs(c.ground, colors, c.remaining, 0, 1.5, byLevel(c.level, [0.22, 0.32, 0.45])),
    ] },
    { level: 2, at: 0.35, play: (kit, c) => [
      kit.slabs(c.ground, colors, c.remaining, 1.5, 2.6, byLevel(c.level, [0.4, 0.4, 0.55])),
    ] },
    { level: 3, at: 0.8, play: (kit, c) => [kit.slabs(c.ground, colors, c.remaining, 2.6, 3.9, 0.7)] },
  ],
}
