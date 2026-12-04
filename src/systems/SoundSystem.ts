/**
 * SoundSystem — manages all game audio using Tone.js.
 *
 * Ocean wave loop (no audio files needed):
 *   Noise('pink') → Filter(lowpass) ← LFO(0.07 Hz) → Volume → Destination
 *
 * A sine LFO slowly sweeps the filter cutoff from 250 Hz → 2 500 Hz and back
 * (~14 s/cycle), mimicking the push-and-pull of ocean waves.
 * No Reverb node — avoids the async OfflineAudioContext setup that can
 * silently stall on some browsers.
 *
 * Area music system:
 *   Each gameplay zone has an AreaId mapped to an MP3 file.
 *   Tone.Player loops the file; a Volume node handles fade in/out.
 *   During battle the area track is silenced (pauseAreaMusic) and restored
 *   afterwards (resumeAreaMusic) without restarting playback.
 *
 * Battle music:
 *   One loop per moon phase (public/music/moonbattle-loops/, see MoonCycle).
 *   Buffers are decoded once and cached; .m4a is the fallback for browsers
 *   without Ogg Opus.
 */

// Type-only import — zero runtime cost, no AudioContext created at module load.
import type * as Tone from 'tone'
import type { MoonPhase } from './MoonCycle'

// Lazily loaded after first user gesture. Shared across all SoundSystem instances.
let _Tone: typeof import('tone') | null = null
async function loadTone(): Promise<typeof import('tone')> {
  if (!_Tone) _Tone = await import('tone')
  return _Tone
}

// ─── Area music registry ──────────────────────────────────────────────────────
// Add new zones here as the game expands.
export type AreaId = 'outdoors_beach'

const AREA_MUSIC_SRC: Record<AreaId, string> = {
  outdoors_beach: '/music/helpabeach.mp3',
}

/** Normal playback volume (dB) for area music — kept lower than SFX/battle. */
const AREA_MUSIC_DB = -14

/** Battle loop volume (dB). The files are mastered at −15 LUFS. */
const BATTLE_MUSIC_DB = -4

/** Seamless loop length of each theme (moonbattle-loops/moonbattle.json → loopSeconds). */
const BATTLE_LOOP_SECONDS: Record<MoonPhase, number> = {
  new: 76.8,
  waxing: 51.2,
  full: 55.6522,
  waning: 76.1905,
  eclipse: 40,
}

/** Battle-end and stats jingles (synthesised — no audio files). */
export type JingleId = 'victory' | 'defeat' | 'escape' | 'stats'

/** [startOffsetSec, note, durationSec] */
type NoteEvent = [number, string, number]
interface JingleScore {
  lead: NoteEvent[]
  bass?: NoteEvent[]
  /** Chords: [startOffsetSec, notes, durationSec] */
  pad?: Array<[number, string[], number]>
  leadType: 'square' | 'triangle' | 'sine' | 'sawtooth'
  /** Rising noise whoosh (escape). */
  whoosh?: boolean
  leadDb: number
  length: number
}

const JINGLES: Record<JingleId, JingleScore> = {
  // Bright major fanfare: C–E–G–C(hold), A–B–C(final chord)
  victory: {
    leadType: 'square', leadDb: -20, length: 2.6,
    lead: [[0, 'C5', 0.12], [0.13, 'E5', 0.12], [0.26, 'G5', 0.12], [0.39, 'C6', 0.5],
           [0.95, 'A5', 0.12], [1.08, 'B5', 0.12], [1.21, 'C6', 1.2]],
    bass: [[0, 'C3', 0.35], [0.39, 'G2', 0.5], [0.95, 'F2', 0.25], [1.21, 'C3', 1.2]],
    pad: [[1.21, ['C4', 'E4', 'G4'], 1.2]],
  },
  // Slow chromatic descent into A minor
  defeat: {
    leadType: 'triangle', leadDb: -14, length: 3.4,
    lead: [[0, 'E4', 0.45], [0.5, 'D#4', 0.45], [1.0, 'D4', 0.45], [1.5, 'C#4', 1.4]],
    bass: [[0, 'A2', 1.4], [1.5, 'A1', 1.6]],
    pad: [[1.5, ['A2', 'C3', 'E3'], 1.6]],
  },
  // Quick rising arpeggio + whoosh — "got away"
  escape: {
    leadType: 'triangle', leadDb: -16, length: 1.2, whoosh: true,
    lead: [[0, 'G4', 0.08], [0.07, 'B4', 0.08], [0.14, 'D5', 0.08], [0.21, 'G5', 0.08], [0.3, 'D6', 0.25]],
    bass: [[0, 'G2', 0.3]],
  },
  // Sparkling bell run for stat updates (EXP / level)
  stats: {
    leadType: 'sine', leadDb: -14, length: 1.1,
    lead: [[0, 'E6', 0.1], [0.08, 'G#6', 0.1], [0.16, 'B6', 0.1], [0.24, 'E7', 0.35]],
    pad: [[0.24, ['E5', 'G#5', 'B5'], 0.6]],
  },
}

export class SoundSystem {
  // ─── Area (zone) background music ────────────────────────────────────────
  // Signal chain:  Player (loop) → Volume → Destination
  //
  // pauseAreaMusic / resumeAreaMusic only ramp the Volume — the Player keeps
  // spinning so the loop resumes from the same position after a battle.
  //
  private areaPlayer: Tone.Player | null = null
  private areaVolume: Tone.Volume | null = null
  private currentAreaId: AreaId | null = null
  private isAreaMusicPlaying = false
  private areaStarting = false
  private areaAbort = false
  /** True while the area track is intentionally silenced for a battle. */
  private areaIsPaused = false

  // ─── Ocean wave nodes ────────────────────────────────────────────────────
  private oceanNoise: Tone.Noise | null = null
  private oceanFilter: Tone.Filter | null = null
  private oceanLFO: Tone.LFO | null = null
  private oceanVolume: Tone.Volume | null = null

  private isOceanPlaying = false
  private oceanStarting = false
  private oceanAbort = false

  // ─── Battle theme (moon-phase loops) ─────────────────────────────────────
  //   Player(buffer, loop) → Volume → Destination
  private battlePlayer: Tone.Player | null = null
  private battleVolume: Tone.Volume | null = null
  private currentBattlePhase: MoonPhase | null = null
  private battleBuffers = new Map<MoonPhase, Tone.ToneAudioBuffer>()
  private battleBufferLoads = new Map<MoonPhase, Promise<Tone.ToneAudioBuffer>>()

  /** performance.now() when the last scheduled jingle finishes. */
  private jingleEndsAt = 0
  private areaResumeToken = 0

  private isBattlePlaying = false
  private battleStarting = false
  private battleAbort = false

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — Area music
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Switch to the background music for the given area, or stop music when
   * called with `null`.  Safe to call while music is already playing —
   * the old track fades out before the new one starts.
   *
   * Must be invoked after (or from within) a user-gesture handler so the
   * browser allows AudioContext to resume.
   */
  async setArea(areaId: AreaId | null): Promise<void> {
    // Already on this area and playing — nothing to do.
    if (areaId === this.currentAreaId && this.isAreaMusicPlaying) return

    // Tear down any current track first (1 s cross-fade out).
    if (this.isAreaMusicPlaying) {
      this.stopAreaMusic(1)
      // Brief pause to let the fade clear before starting the new track.
      await new Promise<void>(resolve => setTimeout(resolve, 1200))
    }

    if (areaId === null) return

    this.areaStarting = true
    this.areaAbort = false
    this.currentAreaId = areaId

    try {
      const T = await loadTone()
      await T.start()
      if (this.areaAbort) return

      this.areaVolume = new T.Volume(-60).toDestination()

      this.areaPlayer = new T.Player({
        url: AREA_MUSIC_SRC[areaId],
        loop: true,
        autostart: false,
        onload: () => {
          if (this.areaAbort || !this.areaPlayer || !this.areaVolume) return
          this.areaPlayer.connect(this.areaVolume)
          this.areaPlayer.start()
          // Only fade in if we are not currently in a battle.
          if (!this.areaIsPaused) {
            this.areaVolume.volume.rampTo(AREA_MUSIC_DB, 3)
          }
          this.isAreaMusicPlaying = true
          console.log(`🎵 SoundSystem: area music started — ${areaId}`)
        },
      })
    } catch (err) {
      console.error('🎵 SoundSystem: area music failed to start', err)
      this._teardownAreaNodes()
    } finally {
      this.areaStarting = false
    }
  }

  /**
   * Silence the area music without stopping playback.
   * Call when entering a battle; the loop keeps its position.
   * @param fadeDuration seconds (default 1)
   */
  pauseAreaMusic(fadeDuration = 1): void {
    this.areaIsPaused = true
    this.areaResumeToken++ // cancel any pending post-jingle resume
    if (!this.isAreaMusicPlaying || !this.areaVolume) return
    this.areaVolume.volume.rampTo(-60, fadeDuration)
  }

  /**
   * Restore the area music volume after a battle ends.
   * @param fadeDuration seconds (default 1.5)
   */
  resumeAreaMusic(fadeDuration = 1.5): void {
    this.areaIsPaused = false
    if (!this.isAreaMusicPlaying || !this.areaVolume) return
    this.areaVolume.volume.rampTo(AREA_MUSIC_DB, fadeDuration)
  }

  /**
   * Resume the area music once every playing jingle has finished
   * (battle end → victory/escape tune → field tune). Cancelled if a new
   * battle pauses the area music in the meantime.
   */
  resumeAreaMusicAfterJingle(fadeDuration = 1.5): void {
    const token = ++this.areaResumeToken
    const waitMs = Math.max(0, this.jingleEndsAt - performance.now())
    window.setTimeout(() => {
      if (token !== this.areaResumeToken) return
      this.resumeAreaMusic(fadeDuration)
    }, waitMs)
  }

  /**
   * Fully stop and dispose area music nodes.
   * @param fadeDuration seconds (default 2)
   */
  stopAreaMusic(fadeDuration = 2): void {
    this.areaAbort = true
    if (!this.isAreaMusicPlaying) return
    this.isAreaMusicPlaying = false
    this.currentAreaId = null

    const player = this.areaPlayer
    const vol    = this.areaVolume
    this.areaPlayer = null
    this.areaVolume = null

    if (fadeDuration > 0 && vol) {
      vol.volume.rampTo(-60, fadeDuration)
    }

    const delay = fadeDuration > 0 ? (fadeDuration + 0.3) * 1000 : 0
    setTimeout(() => {
      try { player?.stop(); player?.dispose() } catch { /* already disposed */ }
      try { vol?.dispose()                    } catch { /* already disposed */ }
    }, delay)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — Ocean
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Start the ocean ambient loop.
   * Must be called from (or after) a user-gesture handler so the browser
   * allows AudioContext to resume.
   */
  async startOceanLoop(): Promise<void> {
    if (this.isOceanPlaying || this.oceanStarting) return
    this.oceanStarting = true
    this.oceanAbort = false

    try {
      const T = await loadTone()
      console.log('🌊 SoundSystem: requesting AudioContext...')
      await T.start()
      console.log('🌊 SoundSystem: AudioContext state =', T.getContext().state)

      if (this.oceanAbort) return

      // ── Signal chain (sink → source) ─────────────────────────────────────

      // Master volume — start silent; ramp in after nodes are connected.
      this.oceanVolume = new T.Volume(-60).toDestination()

      // Lowpass filter sculpts pink noise into surf texture.
      this.oceanFilter = new T.Filter({
        type: 'lowpass',
        frequency: 800,
        rolloff: -12,
      }).connect(this.oceanVolume)

      // LFO sweeps the filter cutoff: 250 Hz ↔ 2 500 Hz at 0.07 Hz (~14 s/cycle).
      this.oceanLFO = new T.LFO({
        type: 'sine',
        frequency: 0.07,
        min: 250,
        max: 2500,
      })
      this.oceanLFO.connect(this.oceanFilter.frequency)
      this.oceanLFO.start()

      // Pink noise — spectrally similar to real ocean surf.
      this.oceanNoise = new T.Noise('pink').connect(this.oceanFilter)
      this.oceanNoise.start()

      // Fade volume in over 3 seconds.
      this.oceanVolume.volume.rampTo(-10, 3)

      this.isOceanPlaying = true
      console.log('🌊 SoundSystem: ocean loop running')
    } catch (err) {
      console.error('🌊 SoundSystem: ocean loop failed to start', err)
      this._teardownOceanNodes()
    } finally {
      this.oceanStarting = false
    }
  }

  /**
   * Stop and dispose the ocean loop.
   * @param fadeDuration Seconds to fade out before disposing nodes (default 2).
   *                     Pass 0 for immediate stop.
   */
  stopOceanLoop(fadeDuration = 2): void {
    this.oceanAbort = true

    if (!this.isOceanPlaying) return
    this.isOceanPlaying = false

    const vol    = this.oceanVolume
    const noise  = this.oceanNoise
    const filter = this.oceanFilter
    const lfo    = this.oceanLFO

    // Null out references immediately for re-entrant safety.
    this.oceanVolume = null
    this.oceanNoise  = null
    this.oceanFilter = null
    this.oceanLFO    = null

    if (fadeDuration > 0 && vol) {
      vol.volume.rampTo(-60, fadeDuration)
    }

    const delay = fadeDuration > 0 ? (fadeDuration + 0.3) * 1000 : 0

    setTimeout(() => {
      try { noise?.stop();  noise?.dispose()  } catch { /* already disposed */ }
      try { lfo?.stop();    lfo?.dispose()    } catch { /* already disposed */ }
      try { filter?.dispose()                 } catch { /* already disposed */ }
      try { vol?.dispose()                    } catch { /* already disposed */ }
    }, delay)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — Battle theme
  // ─────────────────────────────────────────────────────────────────────────

  /** Load (and cache) a phase's battle loop so the next fight starts at once. */
  async preloadBattleTheme(phase: MoonPhase): Promise<void> {
    try { await this._loadBattleBuffer(phase) } catch { /* retried on battle start */ }
  }

  private async _loadBattleBuffer(phase: MoonPhase): Promise<Tone.ToneAudioBuffer> {
    const cached = this.battleBuffers.get(phase)
    if (cached) return cached
    let pending = this.battleBufferLoads.get(phase)
    if (!pending) {
      pending = (async () => {
        const T = await loadTone()
        const base = `/music/moonbattle-loops/moonbattle-${phase}`
        let buf: Tone.ToneAudioBuffer
        try {
          buf = await T.ToneAudioBuffer.fromUrl(`${base}.ogg`)
        } catch {
          // Safari / older iOS cannot decode Ogg Opus — AAC copy of the same loop.
          buf = await T.ToneAudioBuffer.fromUrl(`${base}.m4a`)
        }
        this.battleBuffers.set(phase, buf)
        return buf
      })()
      this.battleBufferLoads.set(phase, pending)
      pending.catch(() => this.battleBufferLoads.delete(phase))
    }
    return pending
  }

  /**
   * Start the battle loop for the current moon phase
   * (public/music/moonbattle-loops/moonbattle-<phase>.ogg). Loops from 0 to
   * the theme's measured loop length; fades in over 0.8 s.
   */
  async startBattleTheme(phase: MoonPhase): Promise<void> {
    if (this.isBattlePlaying || this.battleStarting) return
    this.battleStarting = true
    this.battleAbort = false
    try {
      const T = await loadTone()
      await T.start()
      const buffer = await this._loadBattleBuffer(phase)
      if (this.battleAbort) return

      this.battleVolume = new T.Volume(-60).toDestination()
      this.battlePlayer = new T.Player(buffer).connect(this.battleVolume)
      this.battlePlayer.loop = true
      this.battlePlayer.loopStart = 0
      this.battlePlayer.loopEnd = Math.min(BATTLE_LOOP_SECONDS[phase], buffer.duration)
      this.battlePlayer.start()
      this.battleVolume.volume.rampTo(BATTLE_MUSIC_DB, 0.8)
      this.isBattlePlaying = true
      this.currentBattlePhase = phase
      console.log(`⚔️ SoundSystem: battle theme "${phase}" playing`)
    } catch (err) {
      console.error(`⚔️ SoundSystem: battle theme "${phase}" failed to start`, err)
      this._teardownBattleNodes()
    } finally {
      this.battleStarting = false
    }
  }

  /** Theme currently looping, or null. */
  getBattleThemePhase(): MoonPhase | null {
    return this.isBattlePlaying ? this.currentBattlePhase : null
  }

  /**
   * Stop the battle loop. Buffers stay cached.
   * @param fadeDuration Seconds to fade out (default 1 s — matches the battle exit camera cut).
   */
  stopBattleTheme(fadeDuration = 1): void {
    this.battleAbort = true
    if (!this.isBattlePlaying) return
    this.isBattlePlaying = false
    this.currentBattlePhase = null
    const player = this.battlePlayer
    const vol = this.battleVolume
    this.battlePlayer = null
    this.battleVolume = null
    if (fadeDuration > 0 && vol) vol.volume.rampTo(-60, fadeDuration)
    const delay = fadeDuration > 0 ? (fadeDuration + 0.2) * 1000 : 0
    setTimeout(() => {
      try { player?.stop(); player?.dispose() } catch { /* */ }
      try { vol?.dispose() } catch { /* */ }
    }, delay)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — Jingles (battle end, stats)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Stop the battle loop quickly and play the outcome tune in its place.
   * Area music stays silent; call resumeAreaMusicAfterJingle() to bring it back.
   */
  endBattleMusic(outcome: 'victory' | 'defeat' | 'escape'): void {
    this.stopBattleTheme(0.25)
    this.playJingle(outcome)
  }

  /**
   * Play a one-shot jingle. Scheduled on the AudioContext clock (not the
   * Transport, which the battle loop stops). Returns its length in seconds.
   */
  playJingle(id: JingleId): number {
    const T = _Tone
    const score = JINGLES[id]
    if (!T) return 0
    try {
      const start = T.now() + 0.05
      const out = new T.Volume(-4).toDestination()
      const nodes: Array<{ dispose(): unknown }> = [out]

      const leadVol = new T.Volume(score.leadDb).connect(out)
      const lead = new T.PolySynth(T.Synth, {
        oscillator: { type: score.leadType },
        envelope: { attack: 0.005, decay: 0.12, sustain: 0.35, release: 0.25 },
      }).connect(leadVol)
      nodes.push(leadVol, lead)
      for (const [t, note, d] of score.lead) lead.triggerAttackRelease(note, d, start + t)

      if (score.bass) {
        const bassVol = new T.Volume(-12).connect(out)
        const bass = new T.Synth({
          oscillator: { type: 'triangle' },
          envelope: { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.3 },
        }).connect(bassVol)
        nodes.push(bassVol, bass)
        for (const [t, note, d] of score.bass) bass.triggerAttackRelease(note, d, start + t)
      }

      if (score.pad) {
        const padVol = new T.Volume(-20).connect(out)
        const pad = new T.PolySynth(T.Synth, {
          oscillator: { type: 'sine' },
          envelope: { attack: 0.08, decay: 0.3, sustain: 0.6, release: 0.6 },
        }).connect(padVol)
        nodes.push(padVol, pad)
        for (const [t, notes, d] of score.pad) pad.triggerAttackRelease(notes, d, start + t)
      }

      if (score.whoosh) {
        const filter = new T.Filter({ type: 'bandpass', frequency: 400, Q: 1.2 }).connect(out)
        const noiseVol = new T.Volume(-22).connect(filter)
        const noise = new T.NoiseSynth({
          noise: { type: 'pink' },
          envelope: { attack: 0.08, decay: 0.3, sustain: 0, release: 0.2 },
        }).connect(noiseVol)
        filter.frequency.setValueAtTime(400, start)
        filter.frequency.exponentialRampToValueAtTime(4000, start + 0.45)
        noise.triggerAttackRelease(0.45, start)
        nodes.push(filter, noiseVol, noise)
      }

      const lengthMs = score.length * 1000
      this.jingleEndsAt = Math.max(this.jingleEndsAt, performance.now() + lengthMs)
      window.setTimeout(() => {
        for (const n of nodes.reverse()) { try { n.dispose() } catch { /* */ } }
      }, lengthMs + 800)
      return score.length
    } catch {
      return 0 // AudioContext not ready
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — Footstep SFX
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Play a single footstep sound.  Uses the already-loaded Tone instance if
   * available; silently skips when the AudioContext has not yet been unlocked.
   * @param kind   'walk' | 'run' | 'sprint' — controls pitch/character
   */
  playFootstep(kind: 'walk' | 'run' | 'sprint' = 'walk'): void {
    const T = _Tone
    if (!T) return
    try {
      // Thud: short noise burst through a bandpass filter
      const vol = new T.Volume(-18).toDestination()
      const filt = new T.Filter({
        type: 'bandpass',
        frequency: kind === 'sprint' ? 220 : kind === 'run' ? 180 : 140,
        Q: 1.2,
      }).connect(vol)
      const synth = new T.NoiseSynth({
        noise: { type: 'pink' },
        envelope: { attack: 0.001, decay: kind === 'sprint' ? 0.055 : kind === 'run' ? 0.07 : 0.09, sustain: 0, release: 0.01 },
      }).connect(filt)
      synth.triggerAttackRelease('32n')
      // Dispose after sound completes (decay + small buffer)
      const disposeMs = (kind === 'sprint' ? 0.055 : kind === 'run' ? 0.07 : 0.09) * 1000 + 100
      setTimeout(() => {
        try { synth.dispose() } catch { /* */ }
        try { filt.dispose()  } catch { /* */ }
        try { vol.dispose()   } catch { /* */ }
      }, disposeMs)
    } catch { /* AudioContext not ready */ }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — UI SFX
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Supported UI sound effect types:
   * - hover         : soft tick when a menu item is highlighted
   * - click         : crisp tap on button press
   * - itemHighlight : chime when an inventory item is focused
   * - menuOpen      : ascending two-note sweep when a panel opens
   * - menuClose     : descending two-note sweep when a panel closes
   * - confirm       : bright ping on successful confirm / accept
   * - cancel        : low thunk on cancel / back
   * - stat          : neutral mid ping (e.g. stat updated)
   * - dud           : short buzz for empty / disabled interaction
   */
  playUISfx(type: 'hover' | 'click' | 'itemHighlight' | 'menuOpen' | 'menuClose' | 'confirm' | 'cancel' | 'stat' | 'dud'): void {
    const T = _Tone
    if (!T) return
    try {
      this._playUISfxInternal(T, type)
    } catch { /* AudioContext not ready */ }
  }

  private _playUISfxInternal(T: typeof import('tone'), type: string): void {
    const vol = new T.Volume(-14).toDestination()
    let disposeMs = 200

    if (type === 'hover') {
      // Soft triangle tick at 900 Hz, 30 ms
      const s = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.002, decay: 0.03, sustain: 0, release: 0.01 } }).connect(vol)
      s.triggerAttackRelease(900, '64n')
      disposeMs = 80
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'click') {
      // Very short noise click
      const s = new T.NoiseSynth({ noise: { type: 'white' }, envelope: { attack: 0.001, decay: 0.012, sustain: 0, release: 0.005 } }).connect(vol)
      s.triggerAttackRelease('64n')
      disposeMs = 60
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'itemHighlight') {
      // Chime: sine at 1 400 Hz, 60 ms decay
      const s = new T.Synth({ oscillator: { type: 'sine' }, envelope: { attack: 0.005, decay: 0.08, sustain: 0, release: 0.02 } }).connect(vol)
      s.triggerAttackRelease(1400, '32n')
      disposeMs = 140
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'menuOpen') {
      // Two-note ascending sweep: 600 → 900 Hz, staggered 60 ms
      const s1 = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.07, sustain: 0, release: 0.02 } }).connect(vol)
      const s2 = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.07, sustain: 0, release: 0.02 } }).connect(vol)
      s1.triggerAttackRelease(600, '32n')
      setTimeout(() => { try { s2.triggerAttackRelease(900, '32n') } catch { /* */ } }, 60)
      disposeMs = 220
      setTimeout(() => { try { s1.dispose(); s2.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'menuClose') {
      // Two-note descending sweep: 900 → 600 Hz, staggered 60 ms
      const s1 = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.07, sustain: 0, release: 0.02 } }).connect(vol)
      const s2 = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.005, decay: 0.07, sustain: 0, release: 0.02 } }).connect(vol)
      s1.triggerAttackRelease(900, '32n')
      setTimeout(() => { try { s2.triggerAttackRelease(600, '32n') } catch { /* */ } }, 60)
      disposeMs = 220
      setTimeout(() => { try { s1.dispose(); s2.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'confirm') {
      // Bright ping: sine at 1 600 Hz, short
      const s = new T.Synth({ oscillator: { type: 'sine' }, envelope: { attack: 0.003, decay: 0.10, sustain: 0, release: 0.03 } }).connect(vol)
      s.triggerAttackRelease(1600, '32n')
      disposeMs = 180
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'cancel') {
      // Low thunk: triangle at 350 Hz
      const s = new T.Synth({ oscillator: { type: 'triangle' }, envelope: { attack: 0.002, decay: 0.07, sustain: 0, release: 0.02 } }).connect(vol)
      s.triggerAttackRelease(350, '32n')
      disposeMs = 140
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'stat') {
      // Neutral mid ping: sine at 1 000 Hz
      const s = new T.Synth({ oscillator: { type: 'sine' }, envelope: { attack: 0.003, decay: 0.08, sustain: 0, release: 0.02 } }).connect(vol)
      s.triggerAttackRelease(1000, '32n')
      disposeMs = 150
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)

    } else if (type === 'dud') {
      // Short low buzz: square at 180 Hz, very fast decay
      const s = new T.Synth({ oscillator: { type: 'square' }, envelope: { attack: 0.001, decay: 0.035, sustain: 0, release: 0.01 } }).connect(vol)
      s.triggerAttackRelease(180, '64n')
      disposeMs = 80
      setTimeout(() => { try { s.dispose() } catch { /* */ } }, disposeMs)
    }

    setTimeout(() => { try { vol.dispose() } catch { /* */ } }, disposeMs + 50)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Public API — lifecycle
  // ─────────────────────────────────────────────────────────────────────────

  /** Dispose all resources immediately (e.g. on page unload). */
  dispose(): void {
    this.stopAreaMusic(0)
    this.stopOceanLoop(0)
    this.stopBattleTheme(0)
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ─────────────────────────────────────────────────────────────────────────

  private _teardownAreaNodes(): void {
    try { this.areaPlayer?.stop(); this.areaPlayer?.dispose() } catch { /* */ }
    try { this.areaVolume?.dispose()                          } catch { /* */ }
    this.areaPlayer = null
    this.areaVolume = null
    this.isAreaMusicPlaying = false
    this.currentAreaId = null
  }

  private _teardownOceanNodes(): void {
    try { this.oceanNoise?.stop();  this.oceanNoise?.dispose()  } catch { /* */ }
    try { this.oceanLFO?.stop();    this.oceanLFO?.dispose()    } catch { /* */ }
    try { this.oceanFilter?.dispose()                           } catch { /* */ }
    try { this.oceanVolume?.dispose()                          } catch { /* */ }
    this.oceanNoise  = null
    this.oceanLFO    = null
    this.oceanFilter = null
    this.oceanVolume = null
  }

  private _teardownBattleNodes(): void {
    try { this.battlePlayer?.stop(); this.battlePlayer?.dispose() } catch { /* */ }
    try { this.battleVolume?.dispose()                            } catch { /* */ }
    this.battlePlayer = null
    this.battleVolume = null
    this.isBattlePlaying = false
  }
}
