/**
 * Haptics — controller rumble (Gamepad API). A no-op without a connected pad
 * or on browsers without vibration support. Used by BattleSystem when the
 * party takes damage.
 */

interface RumbleActuator {
  playEffect?: (type: string, params: Record<string, number>) => Promise<unknown>
}
interface PulseActuator {
  pulse?: (value: number, duration: number) => Promise<unknown>
}

/** Rumble every connected pad. `strength` 0..1, `ms` duration. */
export function rumble(strength: number, ms: number): void {
  const s = Math.max(0, Math.min(1, strength))
  if (s <= 0 || ms <= 0 || !('getGamepads' in navigator)) return
  let pads: (Gamepad | null)[] = []
  try { pads = Array.from(navigator.getGamepads?.() ?? []) } catch { return }
  for (const pad of pads) {
    if (!pad?.connected) continue
    const act = (pad as unknown as { vibrationActuator?: RumbleActuator }).vibrationActuator
    if (act?.playEffect) {
      act.playEffect('dual-rumble', {
        startDelay: 0, duration: Math.round(ms), strongMagnitude: s, weakMagnitude: Math.min(1, s * 0.8 + 0.2),
      }).catch(() => { /* unsupported */ })
      continue
    }
    const haptic = (pad as unknown as { hapticActuators?: PulseActuator[] }).hapticActuators?.[0]
    haptic?.pulse?.(s, ms)?.catch?.(() => { /* unsupported */ })
  }
}
