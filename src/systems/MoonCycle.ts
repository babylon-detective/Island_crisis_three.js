/**
 * MoonCycle — the island's moon, driven by the player's footsteps.
 *
 *   new → waxing → full → waning   (48 steps per phase; 4 phases = 1 rotation)
 *
 * The phase picks the battle theme (SoundSystem.startBattleTheme) and is shown
 * by MoonPhaseHUD. An eclipse is rare: at the start of each rotation there is
 * an ECLIPSE_CHANCE roll, and it is forced once 7 rotations have passed
 * without one, so it happens at least once every 8 rotations. An eclipse
 * takes the place of that rotation's full moon.
 *
 * Persisted in localStorage (non-fatal when storage is unavailable).
 */

export type MoonPhase = 'new' | 'waxing' | 'full' | 'waning' | 'eclipse'

export const STEPS_PER_PHASE = 48
const CYCLE: readonly Exclude<MoonPhase, 'eclipse'>[] = ['new', 'waxing', 'full', 'waning']
const ECLIPSE_CHANCE = 0.15
/** Rotations without an eclipse before one is forced (→ at least 1 per 8). */
const MAX_ROTATIONS_WITHOUT_ECLIPSE = 7
const STORAGE_KEY = 'island-crisis.moon_v1'

export interface MoonState {
  steps: number
  phaseIndex: number
  rotation: number
  rotationsSinceEclipse: number
  eclipseThisRotation: boolean
}

const DEFAULT_STATE: MoonState = { steps: 0, phaseIndex: 0, rotation: 0, rotationsSinceEclipse: 0, eclipseThisRotation: false }

export class MoonCycle {
  private state: MoonState
  private listeners: Array<(phase: MoonPhase) => void> = []

  constructor() {
    this.state = this.load()
    // Step saves are throttled — flush the last few on leave.
    window.addEventListener('pagehide', () => this.save())
  }

  /** Save-slot snapshot (SaveSystem participant). */
  exportState(): MoonState { return { ...this.state } }

  importState(data: Partial<MoonState> | null | undefined): void {
    const before = this.getPhase()
    this.state = { ...DEFAULT_STATE, ...(data ?? {}) }
    this.state.phaseIndex = Math.max(0, Math.min(CYCLE.length - 1, Math.floor(this.state.phaseIndex)))
    this.save()
    if (this.getPhase() !== before) this.emit()
  }

  getPhase(): MoonPhase {
    const p = CYCLE[this.state.phaseIndex]
    return p === 'full' && this.state.eclipseThisRotation ? 'eclipse' : p
  }

  /** 0..3 position within the rotation (eclipse sits at 2). */
  getPhaseIndex(): number { return this.state.phaseIndex }

  /** 0..1 progress through the current phase. */
  getProgress(): number { return this.state.steps / STEPS_PER_PHASE }

  getRotation(): number { return this.state.rotation }

  /** True when this rotation's full moon will be (or is) an eclipse. */
  hasEclipseThisRotation(): boolean { return this.state.eclipseThisRotation }

  /** Count one player footstep. */
  addStep(): void {
    const s = this.state
    s.steps++
    if (s.steps < STEPS_PER_PHASE) {
      this.saveThrottled()
      return
    }
    s.steps = 0
    s.phaseIndex = (s.phaseIndex + 1) % CYCLE.length
    if (s.phaseIndex === 0) this.startRotation()
    this.save()
    this.emit()
  }

  onChange(cb: (phase: MoonPhase) => void): () => void {
    this.listeners.push(cb)
    return () => { this.listeners = this.listeners.filter(l => l !== cb) }
  }

  /** Debug: jump to a phase ('eclipse' = this rotation's full moon as an eclipse). */
  setPhase(phase: MoonPhase): void {
    const s = this.state
    s.steps = 0
    if (phase === 'eclipse') {
      s.phaseIndex = CYCLE.indexOf('full')
      if (!s.eclipseThisRotation) { s.eclipseThisRotation = true; s.rotationsSinceEclipse = 0 }
    } else {
      s.phaseIndex = CYCLE.indexOf(phase)
      if (phase === 'full') s.eclipseThisRotation = false
    }
    this.save()
    this.emit()
  }

  /** Debug: advance whole phases (as if 48 steps were walked each). */
  advancePhases(count = 1): void {
    for (let i = 0; i < count; i++) {
      this.state.steps = STEPS_PER_PHASE - 1
      this.addStep()
    }
  }

  reset(): void {
    this.state = { ...DEFAULT_STATE }
    this.save()
    this.emit()
  }

  describe(): string {
    const s = this.state
    return `${this.getPhase()} · step ${s.steps}/${STEPS_PER_PHASE} · rotation ${s.rotation} · ` +
      `${s.rotationsSinceEclipse} rotation(s) since eclipse${s.eclipseThisRotation ? ' · eclipse this rotation' : ''}`
  }

  private startRotation(): void {
    const s = this.state
    s.rotation++
    // eclipseThisRotation refers to the rotation that just ended.
    if (s.eclipseThisRotation) s.rotationsSinceEclipse = 0
    else s.rotationsSinceEclipse++
    const forced = s.rotationsSinceEclipse >= MAX_ROTATIONS_WITHOUT_ECLIPSE
    s.eclipseThisRotation = forced || Math.random() < ECLIPSE_CHANCE
    if (s.eclipseThisRotation) s.rotationsSinceEclipse = 0
  }

  private emit(): void {
    const phase = this.getPhase()
    for (const l of this.listeners) {
      try { l(phase) } catch (err) { console.error('🌙 MoonCycle listener failed', err) }
    }
  }

  private lastSave = 0
  private saveThrottled(): void {
    const now = performance.now()
    if (now - this.lastSave > 2000) this.save()
  }

  private save(): void {
    this.lastSave = performance.now()
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state)) } catch { /* non-fatal */ }
  }

  private load(): MoonState {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return { ...DEFAULT_STATE }
      const p = JSON.parse(raw) as Partial<MoonState>
      const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0)
      return {
        steps: int(p.steps, STEPS_PER_PHASE - 1),
        phaseIndex: int(p.phaseIndex, CYCLE.length - 1),
        rotation: int(p.rotation, Number.MAX_SAFE_INTEGER),
        rotationsSinceEclipse: int(p.rotationsSinceEclipse, MAX_ROTATIONS_WITHOUT_ECLIPSE),
        eclipseThisRotation: p.eclipseThisRotation === true,
      }
    } catch {
      return { ...DEFAULT_STATE }
    }
  }
}
