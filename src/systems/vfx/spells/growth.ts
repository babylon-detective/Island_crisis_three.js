/** Growth: vines → thick spiked stems → a tree trunk with spiked vines. */
import type { SpellEffectDef } from './SpellTypes'
import { byLevel } from './SpellTypes'

/** color = bark, color2 = fresh growth. */
const vine = { color: 0x3f5a24, color2: 0x8fc24a }
const wood = { color: 0x5b4128, color2: 0x7a9a3e }

export const growth: SpellEffectDef = {
  family: 'growth',
  colors: { color: 0x7fd14a, color2: 0xf2e39a },
  hitAt: [0.55, 1.1, 1.75],
  endAt: [1.6, 2.3, 3.1],
  layers: [
    { level: 1, at: 0, play: (kit, c) => [
      kit.decal('cracks', c.ground, wood, c.remaining, byLevel(c.level, [1.2, 1.7, 2.3])),
      ...kit.vines(c.ground, vine, {
        count: 6, duration: c.remaining, radius: 0.75, topRadius: 0.55, height: [1.1, 1.8], thickness: [0.05, 0.08], curl: [1.5, 3], stagger: 0.25,
      }),
    ] },
    { level: 2, at: 0.5, play: (kit, c) => kit.vines(c.ground, wood, {
      count: 4, duration: c.remaining, radius: 1.05, topRadius: 0.45, height: [1.9, 2.5], thickness: [0.11, 0.16], curl: [0.6, 1.4],
      thorns: 9, thornLength: 0.34,
    }) },
    { level: 3, at: 1.05, play: (kit, c) => {
      // The trunk (three braided stems) rises just behind the target so it stays visible.
      const back = c.ground.clone().sub(c.hands).setY(0)
      if (back.lengthSq() > 1e-4) back.normalize()
      const trunkAt = c.ground.clone().addScaledVector(back, 0.95)
      return [
        ...kit.vines(trunkAt, wood, {
          count: 3, duration: c.remaining, radius: 0.24, topRadius: 1.6, height: [3.4, 4.2], thickness: [0.3, 0.38], curl: [1.2, 1.8], growTime: 0.7,
        }),
        ...kit.vines(c.ground, vine, {
          count: 7, duration: c.remaining, radius: 1.5, topRadius: 0.3, height: [2.2, 3], thickness: [0.08, 0.12], curl: [1, 2.2],
          stagger: 0.25, thorns: 10, thornLength: 0.28,
        }),
      ]
    } },
    { level: 3, at: 1.75, play: (kit, c) => [kit.burst(c.chest, { color: 0x7fd14a, color2: 0xf2e39a }, 0.45, 1.5)] },
  ],
}
