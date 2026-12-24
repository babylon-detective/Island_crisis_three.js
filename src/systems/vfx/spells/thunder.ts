/** Thunder: one bolt → circling arcs collapse into a strike → three strikes. */
import * as THREE from 'three'
import type { SpellContext, SpellEffectDef } from './SpellTypes'
import type { SpellKit } from './SpellKit'

const colors = { color: 0x6a8dff, color2: 0xffffff }

const strike = (size: number) => (kit: SpellKit, c: SpellContext) => {
  const sky = c.ground.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2.5, 8, (Math.random() - 0.5) * 2.5))
  return [
    kit.bolt(sky, c.ground, colors, 0.45, 0.16 * size),
    kit.burst(c.chest, colors, 0.35, 0.8 * size),
    kit.ring(c.ground, colors, 0.45, 1.5 * size),
  ]
}

export const thunder: SpellEffectDef = {
  family: 'thunder',
  colors,
  hitAt: [0.1, 1.2, 2.15],
  endAt: [0.6, 1.7, 2.65],
  layers: [
    { level: 1, at: 0.1, play: strike(1) },
    { level: 2, at: 0.35, play: (kit, c) => [kit.arcs(c.chest, colors, 0.85, 1.5, 0.07)] },
    { level: 2, at: 1.2, play: strike(1.35) },
    { level: 3, at: 1.65, play: strike(1.6) },
    { level: 3, at: 2.15, play: strike(2.3) },
  ],
}
