/**
 * FieldHighlighter — shows which background objects the aimed field ability can
 * act on, and which one is locked.
 *
 * While FieldTargetMode is active every candidate (a dead tree, a water spot, a
 * spawned interactable…) glows in the ability's element colour: an additive
 * outline shell plus an inner rim, drawn on child meshes that share the
 * original geometry (the level / LOD materials are never touched). Objects
 * without meshes (water spots) get a soft ground ring instead. The locked
 * target glows brighter and carries a bracket label above it.
 *
 * Lock: `pickByAim(yaw)` returns the candidate closest to the camera's aim
 * line (the orbit looks past the player), with hysteresis so the lock doesn't
 * flicker between neighbours. See docs/ABILITY_SYSTEM.md.
 */
import * as THREE from 'three'
import { SHADERS } from '../../shaderImports'
import type { Interactable } from './FieldInteractables'
import type { VFXSystem, VFXHandle, VFXColors } from '../vfx/VFXSystem'

/** Max angle between the aim line and a candidate for the camera to lock it. */
const LOCK_CONE = THREE.MathUtils.degToRad(40)
/** A new candidate must be this much closer to the aim line to steal the lock. */
const LOCK_HYSTERESIS = THREE.MathUtils.degToRad(7)
const OUTLINE_PUSH = 0.06
const BASE_INTENSITY = 0.55
const LOCKED_INTENSITY = 1.25

interface Glow {
  inst: Interactable
  shells: THREE.Mesh[]
  ring: VFXHandle | null
}

export class FieldHighlighter {
  private glows: Glow[] = []
  private locked: Interactable | null = null
  private time = 0
  private outlineMat: THREE.ShaderMaterial
  private rimMat: THREE.ShaderMaterial
  private lockedOutline: THREE.ShaderMaterial
  private lockedRim: THREE.ShaderMaterial
  private bracket: HTMLDivElement
  private readonly tmp = new THREE.Vector3()

  constructor(
    candidates: Interactable[],
    meshesOf: (inst: Interactable) => THREE.Mesh[],
    colors: VFXColors,
    private readonly vfx: VFXSystem | null,
    private readonly labelOf: (inst: Interactable) => string,
  ) {
    const color = new THREE.Color(colors.color)
    this.outlineMat = this.makeMaterial(color, OUTLINE_PUSH, 0, BASE_INTENSITY)
    this.rimMat = this.makeMaterial(color, 0, 1, BASE_INTENSITY)
    const hot = color.clone().lerp(new THREE.Color(colors.color2 ?? 0xffffff), 0.35)
    this.lockedOutline = this.makeMaterial(hot, OUTLINE_PUSH * 1.6, 0, LOCKED_INTENSITY)
    this.lockedRim = this.makeMaterial(hot, 0, 1, LOCKED_INTENSITY)

    for (const inst of candidates) {
      const meshes = meshesOf(inst)
      const shells: THREE.Mesh[] = []
      for (const m of meshes) {
        if (!m.geometry?.attributes?.normal) continue
        for (const mat of [this.outlineMat, this.rimMat]) {
          const shell = new THREE.Mesh(m.geometry, mat)
          shell.name = 'field-highlight'
          shell.renderOrder = 900
          shell.frustumCulled = m.frustumCulled
          shell.raycast = () => {} // never block picking / camera rays
          shell.userData.outline = mat === this.outlineMat
          m.add(shell)
          shells.push(shell)
        }
      }
      const ring = shells.length ? null : this.vfx?.targetMarker(inst.root.position, colors, 0.9) ?? null
      this.glows.push({ inst, shells, ring })
    }

    this.bracket = document.createElement('div')
    this.bracket.id = 'field-target-lock'
    this.bracket.style.cssText =
      'position:fixed;left:0;top:0;z-index:12040;pointer-events:none;transform:translate(-50%,-100%);' +
      `display:none;padding:3px 10px;border:2px solid #${hot.getHexString()};border-radius:6px;` +
      `color:#fff;font:bold 13px/1.3 inherit;text-shadow:0 0 6px #000;background:rgba(0,0,0,0.35);` +
      `box-shadow:0 0 12px #${hot.getHexString()};white-space:nowrap;`
    document.body.appendChild(this.bracket)
  }

  private makeMaterial(color: THREE.Color, push: number, rim: number, intensity: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: SHADERS['src/shaders/highlight-vertex.glsl'],
      fragmentShader: SHADERS['src/shaders/highlight-fragment.glsl'],
      uniforms: {
        uColor: { value: color.clone() },
        uIntensity: { value: intensity },
        uTime: { value: 0 },
        uRim: { value: rim },
        uPush: { value: push },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: push > 0 ? THREE.BackSide : THREE.FrontSide,
      fog: false,
    })
  }

  getLocked(): Interactable | null {
    return this.locked
  }

  /** Lock a candidate (brighter glow + bracket); null clears the lock. */
  setLocked(inst: Interactable | null): void {
    if (this.locked === inst) return
    this.locked = inst
    for (const g of this.glows) {
      const hot = g.inst === inst
      for (const s of g.shells) {
        const outline = s.userData.outline === true
        s.material = hot ? (outline ? this.lockedOutline : this.lockedRim) : (outline ? this.outlineMat : this.rimMat)
      }
    }
  }

  /**
   * The candidate nearest the camera's aim line from `origin` (the player),
   * within LOCK_CONE; keeps the current lock unless another is clearly better.
   * `aimYaw` is the camera orbit yaw (camera behind the player → aim = −(sin, cos)).
   */
  pickByAim(origin: THREE.Vector3, aimYaw: number, candidates: Interactable[]): Interactable | null {
    const ax = -Math.sin(aimYaw)
    const az = -Math.cos(aimYaw)
    const angleOf = (c: Interactable): number => {
      const dx = c.root.position.x - origin.x
      const dz = c.root.position.z - origin.z
      const len = Math.hypot(dx, dz)
      if (len < 0.3) return 0
      return Math.acos(THREE.MathUtils.clamp((dx * ax + dz * az) / len, -1, 1))
    }
    let best: Interactable | null = null
    let bestA = LOCK_CONE
    for (const c of candidates) {
      const a = angleOf(c)
      if (a < bestA) { bestA = a; best = c }
    }
    if (!best) return this.locked
    if (this.locked && best !== this.locked && candidates.includes(this.locked)) {
      if (angleOf(this.locked) - bestA < LOCK_HYSTERESIS) return this.locked
    }
    return best
  }

  update(dt: number, camera: THREE.Camera, canvas: HTMLElement, playerPos: THREE.Vector3): void {
    this.time += dt
    for (const m of [this.outlineMat, this.rimMat, this.lockedOutline, this.lockedRim]) m.uniforms.uTime.value = this.time

    const inst = this.locked
    if (!inst) { this.bracket.style.display = 'none'; return }
    const h = typeof inst.data?.h === 'number' ? (inst.data.h as number) : 1.2
    const p = this.tmp.copy(inst.root.position)
    p.y += Math.min(h, 6) + 0.4
    p.project(camera)
    if (p.z > 1 || Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1) { this.bracket.style.display = 'none'; return }
    const rect = canvas.getBoundingClientRect()
    const d = Math.hypot(inst.root.position.x - playerPos.x, inst.root.position.z - playerPos.z)
    this.bracket.textContent = `◇ ${this.labelOf(inst)} · ${d.toFixed(0)} m`
    this.bracket.style.left = `${rect.left + (p.x * 0.5 + 0.5) * rect.width}px`
    this.bracket.style.top = `${rect.top + (-p.y * 0.5 + 0.5) * rect.height}px`
    this.bracket.style.display = 'block'
  }

  dispose(): void {
    for (const g of this.glows) {
      for (const s of g.shells) s.removeFromParent()
      g.ring?.stop()
    }
    this.glows = []
    for (const m of [this.outlineMat, this.rimMat, this.lockedOutline, this.lockedRim]) m.dispose()
    this.bracket.remove()
    this.locked = null
  }
}
