import * as THREE from 'three'
import { SCENE_LIGHT_UNIFORMS, LOCAL_LIGHT_SLOTS } from './SceneLighting'
import { logger, LogModule } from './Logger'

// ============================================================================
// LOCAL LIGHTS — cheap indoor lanterns
// ============================================================================
//
// Lantern anchors are authored in Blender as Empties named LIGHT_<id> with
// custom properties (exported as glTF extras):
//   ic_light_color      hex string, e.g. "#ffb46b"
//   ic_light_intensity  number (shader-scale, ~1 = a bright lantern)
//   ic_light_range      metres (light reaches 0 at this distance)
//   ic_light_mode       "always" (dimmer by day) | "night" (off by day)
//
// A fixed pool of LOCAL_LIGHT_SLOTS shadowless PointLights is assigned to the
// anchors nearest the player. The light count never changes, so no shader
// recompiles. Built-in materials see the PointLights; the custom shaders see
// the same slots through SCENE_LIGHT_UNIFORMS (uLocalLightPos / Color).
// See docs/LIGHTING.md.

export interface LocalLightAnchor {
  id: string
  position: THREE.Vector3
  color: THREE.Color
  intensity: number
  range: number
  mode: 'always' | 'night'
}

interface Slot {
  light: THREE.PointLight
  anchor: LocalLightAnchor | null
  /** 0..1 fade while (re)assigning */
  fade: number
  target: LocalLightAnchor | null
}

export class LocalLightSystem {
  private anchors: LocalLightAnchor[] = []
  private readonly slots: Slot[] = []
  private nightFactor = 0
  private frame = 0
  private time = 0
  /** Max distance from the player for an anchor to get a slot. */
  public activationRange = 25
  /** Global multiplier (debug). */
  public strength = 1
  /** three.js lights are ×π vs the shader scale (Lambert 1/π). */
  public standardLightScale = Math.PI

  constructor(private readonly scene: THREE.Scene) {
    for (let i = 0; i < LOCAL_LIGHT_SLOTS; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 1, 2)
      light.castShadow = false
      light.userData.icLocalPool = true
      light.name = `LocalLightPool_${i}`
      scene.add(light)
      this.slots.push({ light, anchor: null, fade: 0, target: null })
    }
  }

  /** Read LIGHT_* anchors from a loaded level (node world positions + extras). */
  loadFromLevel(root: THREE.Object3D): number {
    this.anchors = []
    root.updateMatrixWorld(true)
    root.traverse(o => {
      if (!/^LIGHT_/i.test(o.name)) return
      const u = o.userData ?? {}
      const p = new THREE.Vector3()
      o.getWorldPosition(p)
      let color = new THREE.Color(0xffb46b)
      try { if (typeof u.ic_light_color === 'string') color = new THREE.Color(u.ic_light_color) } catch { /* keep default */ }
      this.anchors.push({
        id: o.name,
        position: p,
        color,
        intensity: Number(u.ic_light_intensity ?? 1.0),
        range: Number(u.ic_light_range ?? 7),
        mode: u.ic_light_mode === 'night' ? 'night' : 'always',
      })
    })
    logger.info(LogModule.SYSTEM, `LocalLights: ${this.anchors.length} lantern anchors`)
    return this.anchors.length
  }

  getAnchors(): readonly LocalLightAnchor[] {
    return this.anchors
  }

  setNightFactor(f: number): void {
    this.nightFactor = f
  }

  private anchorLevel(a: LocalLightAnchor): number {
    const n = this.nightFactor
    const mode = a.mode === 'night' ? n : 0.6 + 0.4 * n
    return a.intensity * mode * this.strength
  }

  /**
   * A temporary light (a burning tree, a spell) that competes for the pool like
   * any lantern; removed by the returned function. Mode 'always' with no day dimming.
   */
  addTransient(position: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, range: number): () => void {
    const anchor: LocalLightAnchor = {
      id: `transient-${Math.random().toString(36).slice(2, 8)}`,
      position: position.clone(), color: new THREE.Color(color), intensity, range, mode: 'always',
    }
    // anchorLevel() dims 'always' anchors by day; transients compensate
    anchor.intensity = intensity
    this.anchors.push(anchor)
    this.frame = 6 // re-pick next update
    return () => {
      this.anchors = this.anchors.filter(a => a !== anchor)
      this.frame = 6
    }
  }

  update(deltaTime: number, playerPos: THREE.Vector3): void {
    this.time += deltaTime
    // Re-pick the nearest anchors every 6 frames
    if (++this.frame >= 6) {
      this.frame = 0
      const r2 = this.activationRange * this.activationRange
      const near = this.anchors
        .map(a => ({ a, d: a.position.distanceToSquared(playerPos) }))
        .filter(e => e.d < r2 && this.anchorLevel(e.a) > 0.001)
        .sort((x, y) => x.d - y.d)
        .slice(0, this.slots.length)
        .map(e => e.a)
      // Keep slots whose anchor is still wanted; hand free slots to new anchors
      const wanted = new Set(near)
      for (const s of this.slots) s.target = s.anchor && wanted.has(s.anchor) ? s.anchor : null
      for (const s of this.slots) if (s.target) wanted.delete(s.target)
      for (const s of this.slots) {
        if (s.target) continue
        const next = wanted.values().next()
        if (next.done) break
        s.target = next.value
        wanted.delete(next.value)
      }
    }

    // Fade: out of the old anchor, then into the new one (0.3 s each)
    const step = deltaTime / 0.3
    const pos = SCENE_LIGHT_UNIFORMS.uLocalLightPos.value
    const col = SCENE_LIGHT_UNIFORMS.uLocalLightColor.value
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      if (s.anchor !== s.target) {
        s.fade = Math.max(0, s.fade - step)
        if (s.fade === 0) s.anchor = s.target
      } else if (s.anchor) {
        s.fade = Math.min(1, s.fade + step)
      }
      const a = s.anchor
      if (!a || s.fade <= 0) {
        s.light.intensity = 0
        s.light.visible = true // keep the light count constant
        pos[i].w = 0
        continue
      }
      const flicker = 0.94 + 0.06 * Math.sin(this.time * 13.0 + i * 1.7) * Math.sin(this.time * 7.3 + i)
      const level = this.anchorLevel(a) * s.fade * flicker
      s.light.position.copy(a.position)
      s.light.color.copy(a.color)
      s.light.distance = a.range
      s.light.intensity = level * this.standardLightScale * 4 // candela-ish for decay 2
      pos[i].set(a.position.x, a.position.y, a.position.z, a.range)
      col[i].set(a.color.r * level * 4, a.color.g * level * 4, a.color.b * level * 4, 0)
    }
  }

  dispose(): void {
    for (const s of this.slots) this.scene.remove(s.light)
  }
}
