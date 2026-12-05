/**
 * KeeperEffects — the white glow around the save-point Keeper.
 *
 * Takes ownership of the scene object `hologram` (ObjectLoader.loadHologramObject:
 * an icosahedron with hologram-vertex/fragment.glsl) and turns it into the
 * Keeper's halo: its config animations are removed, it is locked against the
 * editor, and it hovers above the Keeper's head. Its shader uniforms are
 * driven here (main's per-frame amplitude line skips it while owned):
 *
 *   idle      uAmplitude 0.15 ± 0.05, slow spin
 *   dialogue  0.35, faster spin
 *   record    spike to 0.9 + scale pulse + ground ring flash (burst())
 *   relocate  halo collapses, Keeper fades out → moves → fades back in
 *
 * Also adds a white point light and an additive ground ring.
 */
import * as THREE from 'three'

export interface HologramHandle {
  mesh: THREE.Mesh
  /** Lock + stop the object's config animations (ObjectManager / AnimationSystem). */
  claim(): void
}

const HALO_HEIGHT = 2.35
const HALO_SCALE = 0.32

export class KeeperEffects {
  private halo: THREE.Mesh | null = null
  private ownsHalo = false
  private light: THREE.PointLight
  private ring: THREE.Mesh
  private ringMat: THREE.MeshBasicMaterial
  private time = 0
  private talking = false
  private burstT = 1 // 0..1 progress, 1 = idle
  private fade = 1 // keeper visibility 0..1
  private fadeTarget = 1
  private anchor = new THREE.Vector3()
  private bodyMaterials: THREE.ShaderMaterial[] = []
  private pendingMove: (() => void) | null = null

  constructor(private scene: THREE.Scene, private keeperModel: THREE.Object3D, hologram: HologramHandle | null) {
    if (hologram) {
      hologram.claim()
      this.halo = hologram.mesh
    } else {
      this.halo = KeeperEffects.makeFallbackHalo()
      this.scene.add(this.halo)
      this.ownsHalo = true
    }
    this.halo.scale.setScalar(HALO_SCALE)
    this.halo.frustumCulled = false

    this.light = new THREE.PointLight(0xeef4ff, 2.2, 9, 1.6)
    this.scene.add(this.light)

    this.ringMat = new THREE.MeshBasicMaterial({
      color: 0xf2f6ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide,
    })
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.95, 48), this.ringMat)
    this.ring.rotation.x = -Math.PI / 2
    this.ring.renderOrder = 2
    this.scene.add(this.ring)

    keeperModel.traverse(c => {
      const m = (c as THREE.Mesh).material
      if (m instanceof THREE.ShaderMaterial) this.bodyMaterials.push(m)
    })
  }

  /** The halo mesh (main skips its default uniform drive). */
  getHaloMesh(): THREE.Mesh | null { return this.halo }

  setTalking(talking: boolean): void { this.talking = talking }

  /** The journey was recorded — flash. */
  burst(): void { this.burstT = 0 }

  /** Fade out, run `move`, fade back in at the new place. */
  relocate(move: () => void): void {
    this.pendingMove = move
    this.fadeTarget = 0
  }

  update(dt: number): void {
    this.time += dt
    const t = this.time
    const keeperPos = this.keeperModel.position
    this.anchor.copy(keeperPos)

    // Fade (relocation): halo + light + ring + body opacity follow `fade`.
    const fadeSpeed = 2.2
    if (this.fade !== this.fadeTarget) {
      const d = Math.sign(this.fadeTarget - this.fade) * fadeSpeed * dt
      this.fade = Math.abs(this.fadeTarget - this.fade) <= Math.abs(d) ? this.fadeTarget : this.fade + d
      if (this.fade === 0 && this.pendingMove) {
        const move = this.pendingMove
        this.pendingMove = null
        move()
        this.fadeTarget = 1
      }
      this.applyBodyFade()
    }

    if (this.burstT < 1) this.burstT = Math.min(1, this.burstT + dt / 1.4)
    const burst = this.burstT < 1 ? Math.sin(this.burstT * Math.PI) : 0

    if (this.halo) {
      const bob = Math.sin(t * 1.6) * 0.08
      this.halo.position.set(keeperPos.x, keeperPos.y + HALO_HEIGHT + bob + burst * 0.25, keeperPos.z)
      const spin = this.talking ? 1.4 : 0.5
      this.halo.rotation.x += dt * spin * 0.6
      this.halo.rotation.y += dt * spin * (1 + burst * 6)
      this.halo.scale.setScalar(HALO_SCALE * this.fade * (1 + burst * 0.9))
      this.halo.visible = this.fade > 0.01
      const mat = this.halo.material as THREE.ShaderMaterial
      if (mat?.uniforms) {
        if (mat.uniforms.uTime) mat.uniforms.uTime.value = t
        if (mat.uniforms.uAmplitude) {
          const base = this.talking ? 0.35 : 0.15 + Math.sin(t * 0.8) * 0.05
          mat.uniforms.uAmplitude.value = base + burst * 0.75
        }
      }
    }

    this.light.position.set(keeperPos.x, keeperPos.y + 1.6, keeperPos.z)
    this.light.intensity = (2.0 + Math.sin(t * 2.1) * 0.35 + burst * 6) * this.fade

    this.ring.position.set(keeperPos.x, keeperPos.y + 0.04, keeperPos.z)
    const pulse = 1 + Math.sin(t * 2.4) * 0.06 + burst * 1.8
    this.ring.scale.setScalar(pulse)
    this.ringMat.opacity = (0.28 + Math.sin(t * 2.4) * 0.08 + burst * 0.5) * this.fade
  }

  private applyBodyFade(): void {
    const translucent = this.fade < 0.999
    this.keeperModel.visible = this.fade > 0.02
    for (const m of this.bodyMaterials) {
      m.transparent = translucent
      if (m.uniforms.uOpacity) m.uniforms.uOpacity.value = this.fade
      m.opacity = this.fade
      m.depthWrite = !translucent
    }
  }

  private static makeFallbackHalo(): THREE.Mesh {
    const geo = new THREE.IcosahedronGeometry(1, 4)
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending })
    const m = new THREE.Mesh(geo, mat)
    m.name = 'keeper-halo-fallback'
    return m
  }

  dispose(): void {
    this.scene.remove(this.light)
    this.scene.remove(this.ring)
    this.ring.geometry.dispose()
    this.ringMat.dispose()
    if (this.ownsHalo && this.halo) this.scene.remove(this.halo)
  }
}
