/**
 * GamepadLook — feel of the right-stick camera (docs/INPUT_CONTROL_ARCHITECTURE.md › Gamepad).
 *
 *   stick ─► radial deadzone (rescaled, InputSystem) ─► response curve
 *         ─► target angular velocity (yaw / pitch max rates, hold-to-boost)
 *         ─► eased toward the target (time constant `smoothing`) ─► yaw / pitch
 *
 * Shared by InputSystem (deadzone) and CameraManager (curve / rates / easing).
 * Tunable live in the debug editor (Camera › 🎮 Gamepad look) and persisted.
 */
import { registerEditorSection, addEditorPrintButton } from './DebugGUIManager'

export interface GamepadLookConfig {
  /** rad/s at full tilt, horizontal (~170°/s). */
  yawSpeed: number
  /** rad/s at full tilt, vertical. */
  pitchSpeed: number
  /** Response exponent: >1 = finer control near the centre. */
  curve: number
  /** Seconds — time constant easing angular velocity toward the stick target. */
  smoothing: number
  /** Seconds held near full tilt before the turn boost kicks in. */
  boostAfter: number
  /** Speed multiplier while held at full tilt. */
  boost: number
  invertY: boolean
  /** Right-stick inner deadzone (radial, rescaled). */
  deadzone: number
  /** Right-stick outer deadzone: magnitudes above this count as full tilt. */
  outerDeadzone: number
}

export const GAMEPAD_LOOK_DEFAULTS: GamepadLookConfig = {
  yawSpeed: 3.0,
  pitchSpeed: 1.8,
  curve: 2.2,
  smoothing: 0.09,
  boostAfter: 0.45,
  boost: 1.6,
  invertY: false,
  deadzone: 0.15,
  outerDeadzone: 0.95,
}

const STORAGE_KEY = 'island-crisis.gamepadLook_v1'

function load(): GamepadLookConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return { ...GAMEPAD_LOOK_DEFAULTS, ...(JSON.parse(raw) as Partial<GamepadLookConfig>) }
  } catch { /* storage unavailable */ }
  return { ...GAMEPAD_LOOK_DEFAULTS }
}

/** Live config (mutated by the editor). */
export const GAMEPAD_LOOK: GamepadLookConfig = load()

export function saveGamepadLook(): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(GAMEPAD_LOOK)) } catch { /* non-fatal */ }
}

/**
 * Radial deadzone with rescale: output starts at 0 just past `inner` (no jump),
 * reaches 1 at `outer`, and diagonals behave like straight directions.
 */
export function radialDeadzone(x: number, y: number, inner: number, outer = 1): [number, number] {
  const m = Math.hypot(x, y)
  if (m <= inner || m === 0) return [0, 0]
  const span = Math.max(1e-3, outer - inner)
  const scaled = Math.min(1, (m - inner) / span)
  return [(x / m) * scaled, (y / m) * scaled]
}

// ─── Left stick (movement) ───────────────────────────────────────────────────

export interface GamepadMoveConfig {
  /** Inner radial deadzone (rescaled). */
  deadzone: number
  /** Magnitudes above this count as full tilt (real sticks rarely reach 1.0, esp. diagonals). */
  outerDeadzone: number
  /** Tilt at which movement reaches full D-pad speed. */
  fullSpeedAt: number
  /** Speed scale just past the deadzone (gentle creep for careful positioning). */
  minScale: number
}

export const GAMEPAD_MOVE_DEFAULTS: GamepadMoveConfig = { deadzone: 0.18, outerDeadzone: 0.9, fullSpeedAt: 0.5, minScale: 0.45 }

const MOVE_KEY = 'island-crisis.gamepadMove_v1'

export const GAMEPAD_MOVE: GamepadMoveConfig = (() => {
  try {
    const raw = localStorage.getItem(MOVE_KEY)
    if (raw) return { ...GAMEPAD_MOVE_DEFAULTS, ...(JSON.parse(raw) as Partial<GamepadMoveConfig>) }
  } catch { /* storage unavailable */ }
  return { ...GAMEPAD_MOVE_DEFAULTS }
})()

export function saveGamepadMove(): void {
  try { localStorage.setItem(MOVE_KEY, JSON.stringify(GAMEPAD_MOVE)) } catch { /* non-fatal */ }
}

/** Stick magnitude (after deadzone) → speed scale: full D-pad speed from `fullSpeedAt`. */
export function moveSpeedScale(magnitude: number): number {
  const c = GAMEPAD_MOVE
  if (magnitude <= 0) return 0
  if (magnitude >= c.fullSpeedAt) return 1
  return c.minScale + (1 - c.minScale) * (magnitude / Math.max(0.01, c.fullSpeedAt))
}

registerEditorSection('camera', {
  id: 'gamepad-move',
  build: gui => {
    const f = gui.addFolder('🎮 Gamepad move')
    const c = GAMEPAD_MOVE
    const onChange = () => saveGamepadMove()
    f.add(c, 'deadzone', 0, 0.4, 0.01).name('Inner deadzone').onChange(onChange)
    f.add(c, 'outerDeadzone', 0.6, 1, 0.01).name('Outer deadzone').onChange(onChange)
    f.add(c, 'fullSpeedAt', 0.1, 1, 0.05).name('Full speed at tilt').onChange(onChange)
    f.add(c, 'minScale', 0, 1, 0.05).name('Min speed scale').onChange(onChange)
    f.add({ reset: () => { Object.assign(c, GAMEPAD_MOVE_DEFAULTS); saveGamepadMove(); f.controllersRecursive().forEach(ctl => ctl.updateDisplay()) } }, 'reset').name('↺ Defaults')
    addEditorPrintButton(f, 'Gamepad move', () => GAMEPAD_MOVE)
  },
})

registerEditorSection('camera', {
  id: 'gamepad-look',
  build: gui => {
    const f = gui.addFolder('🎮 Gamepad look')
    const c = GAMEPAD_LOOK
    const onChange = () => saveGamepadLook()
    f.add(c, 'yawSpeed', 0.5, 8, 0.1).name('Yaw speed (rad/s)').onChange(onChange)
    f.add(c, 'pitchSpeed', 0.3, 6, 0.1).name('Pitch speed (rad/s)').onChange(onChange)
    f.add(c, 'curve', 1, 4, 0.1).name('Response curve').onChange(onChange)
    f.add(c, 'smoothing', 0, 0.4, 0.01).name('Smoothing (s)').onChange(onChange)
    f.add(c, 'boost', 1, 3, 0.05).name('Full-tilt boost ×').onChange(onChange)
    f.add(c, 'boostAfter', 0, 2, 0.05).name('Boost after (s)').onChange(onChange)
    f.add(c, 'deadzone', 0, 0.4, 0.01).name('Inner deadzone').onChange(onChange)
    f.add(c, 'outerDeadzone', 0.6, 1, 0.01).name('Outer deadzone').onChange(onChange)
    f.add(c, 'invertY').name('Invert Y').onChange(onChange)
    f.add({ reset: () => { Object.assign(c, GAMEPAD_LOOK_DEFAULTS); saveGamepadLook(); f.controllersRecursive().forEach(ctl => ctl.updateDisplay()) } }, 'reset').name('↺ Defaults')
    addEditorPrintButton(f, 'Gamepad look', () => GAMEPAD_LOOK)
  },
})
