/**
 * PartyTurntable — small live 3D preview of a party member for the Deep Menu
 * PARTY card. One WebGLRenderer per mounted canvas; it renders only while
 * the canvas is on screen (its card is the current one) and disposes itself
 * when the canvas leaves the DOM (menu closed / rebuilt).
 *
 * Rotation: auto-spin; drag (mouse / touch), Q / E, or the gamepad right
 * stick (main → spinTurntable()) turn it by hand.
 */
import * as THREE from 'three'

export interface TurntableModelSource {
  /** A fresh, tinted clone of the character for `look` (null = the Player). */
  createModel(look: string | null): THREE.Object3D | null
  /** An idle clip to loop on the clone (bones share UAL names). */
  getIdleClip(): THREE.AnimationClip | null
}

let current: PartyTurntable | null = null

/** Gamepad right stick / external nudges (radians). */
export function spinTurntable(delta: number): void {
  current?.nudge(delta)
}

export class PartyTurntable {
  private renderer: THREE.WebGLRenderer | null
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50)
  private pivot = new THREE.Group()
  private model: THREE.Object3D | null = null
  private mixer: THREE.AnimationMixer | null = null
  private raf = 0
  private last = performance.now()
  private yaw = 0.4
  private manualUntil = 0
  private dragging = false
  private dragX = 0
  private disc: THREE.Mesh
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.code === 'KeyQ') { this.nudge(-0.35); e.preventDefault() }
    else if (e.code === 'KeyE') { this.nudge(0.35); e.preventDefault() }
  }

  /**
   * `stage`: the wide Deep Menu's centre stage — renders whenever its canvas is
   * on screen (no PARTY-card carousel checks).
   */
  constructor(
    private canvas: HTMLCanvasElement,
    private source: TurntableModelSource,
    look: string | null,
    ringColor: string,
    private stage = false,
  ) {
    let r: THREE.WebGLRenderer | null = null
    try {
      r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' })
      r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
      r.outputColorSpace = THREE.SRGBColorSpace
    } catch (err) {
      console.warn('🧑‍🤝‍🧑 Turntable: WebGL unavailable', err)
    }
    this.renderer = r

    this.camera.position.set(0, 1.15, 5.2)
    this.camera.lookAt(0, 0.92, 0)
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.8))
    const key = new THREE.DirectionalLight(0xffffff, 1.4)
    key.position.set(2, 3, 3)
    this.scene.add(key)
    const rim = new THREE.DirectionalLight(0xbfd4ff, 0.9)
    rim.position.set(-3, 2, -2)
    this.scene.add(rim)
    this.scene.add(this.pivot)

    const disc = this.disc = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.78, 48),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(ringColor), transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    )
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.01
    this.scene.add(disc)

    this.setLook(look, ringColor)

    canvas.style.touchAction = 'none'
    canvas.addEventListener('pointerdown', e => { this.dragging = true; this.dragX = e.clientX; canvas.setPointerCapture?.(e.pointerId); e.stopPropagation() })
    canvas.addEventListener('pointermove', e => {
      if (!this.dragging) return
      this.nudge((e.clientX - this.dragX) * 0.012)
      this.dragX = e.clientX
    })
    const end = () => { this.dragging = false }
    canvas.addEventListener('pointerup', end)
    canvas.addEventListener('pointercancel', end)
    // Horizontal swipes on the canvas rotate the model instead of changing card.
    canvas.addEventListener('touchstart', e => e.stopPropagation(), { passive: true })
    canvas.addEventListener('touchend', e => e.stopPropagation(), { passive: true })
    window.addEventListener('keydown', this.onKey)

    current?.dispose()
    current = this
    this.raf = requestAnimationFrame(t => this.frame(t))
  }

  setLook(look: string | null, ringColor: string): void {
    if (this.model) {
      this.pivot.remove(this.model)
      this.mixer?.stopAllAction()
      this.mixer = null
    }
    this.model = this.source.createModel(look)
    if (this.disc) (this.disc.material as THREE.MeshBasicMaterial).color.set(ringColor)
    if (!this.model) return
    this.model.position.set(0, 0, 0)
    this.model.rotation.set(0, 0, 0)
    this.pivot.add(this.model)
    const clip = this.source.getIdleClip()
    if (clip) {
      this.mixer = new THREE.AnimationMixer(this.model)
      this.mixer.clipAction(clip).play()
    }
  }

  nudge(delta: number): void {
    this.yaw += delta
    this.manualUntil = performance.now() + 2500
  }

  /** On screen = attached and horizontally inside its scrolling card viewport. */
  private onScreen(): boolean {
    const c = this.canvas
    if (!c.isConnected) return false
    const r = c.getBoundingClientRect()
    if (r.width < 2) return false
    if (this.stage) return true
    return r.right > 0 && r.left < window.innerWidth && r.left > -2 && r.right < window.innerWidth + 2 &&
      !!c.closest('[data-party-card]') && this.cardIsCurrent()
  }

  private cardIsCurrent(): boolean {
    const card = this.canvas.closest('[data-party-card]')?.parentElement
    const clip = card?.parentElement?.parentElement
    if (!card || !clip) return true
    const a = card.getBoundingClientRect()
    const b = clip.getBoundingClientRect()
    return Math.abs(a.left - b.left) < 4
  }

  private frame(t: number): void {
    if (current !== this) return
    if (!this.canvas.isConnected) { this.dispose(); return }
    const dt = Math.min(0.1, (t - this.last) / 1000)
    this.last = t
    this.raf = requestAnimationFrame(tt => this.frame(tt))
    if (!this.renderer || !this.onScreen()) return
    if (performance.now() > this.manualUntil && !this.dragging) this.yaw += dt * 0.6
    this.pivot.rotation.y = this.yaw
    this.mixer?.update(dt)
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    const size = this.renderer.getSize(new THREE.Vector2())
    if (size.x !== w || size.y !== h) {
      this.renderer.setSize(w, h, false)
      this.camera.aspect = w / Math.max(1, h)
      this.camera.updateProjectionMatrix()
    }
    this.renderer.render(this.scene, this.camera)
  }

  dispose(): void {
    if (current === this) current = null
    cancelAnimationFrame(this.raf)
    window.removeEventListener('keydown', this.onKey)
    this.mixer?.stopAllAction()
    // Character geometry is shared with the NPC template — only dispose our own pieces.
    this.disc.geometry.dispose()
    ;(this.disc.material as THREE.Material).dispose()
    this.model?.traverse(o => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined
      m?.dispose?.()
    })
    this.renderer?.dispose()
    this.renderer?.forceContextLoss()
    this.renderer = null
  }
}
