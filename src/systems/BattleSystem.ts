import * as THREE from 'three'
import { NPCSystem, NPCInstance } from './NPCSystem'
import { NPCAISystem } from './NPCAISystem'
import { CharacterAnimationSystem } from './CharacterAnimationSystem'
import { CameraManager } from './CameraManager'
import type { BattleCameraShot } from './BattleCameraController'
import { BattleAnimSync, type SyncedBattleSequence } from './BattleAnimSync'
import type { PlayerController } from './PlayerController'
import type { DialogueManager } from './DialogueSystem'
import { logger, LogModule } from './Logger'
import { traceInputCommand, type InputTraceSource } from './InputTrace'
import type { SoundSystem } from './SoundSystem'
import type { MoonPhase } from './MoonCycle'
import type { ItemSystem } from './ItemSystem'
import type { InventoryDisplay, QuickMenuResult, QuickAbilityEntry } from './InventoryDisplay'
import type { PlayerStatsSystem } from './PlayerStatsSystem'
import { type BattleActionId, type BattleActionDef, BATTLE_ACTION_DEFS, ALLY_ACTIONS, getBattleActionOrder } from './BattleActionConfig'
import type { AbilitySystem, BattleAbilityContext, BattleTarget, PartyMember } from './abilities/AbilitySystem'
import type { AbilityDefinition, Element } from './abilities/AbilityTypes'
import type { NPCClass } from './NPCSystem'
import { type PartyRoster, type AllyDefinition, type AllyId, type MemberId, ALLY_DEFS, ALLY_IDS, PLAYER_COMBAT, PLAYER_COLOR } from './party/PartyRoster'
import { type CombatStats, ENEMY_STATS, TURN_TUNING, average, hitChance, rollBasicDamage, rollInitiative } from './party/CombatStats'
import { type MacroEntry, type MacroTargetRule, type PartyPlan, type PlanEntry, DEFAULT_ENTRY, MAX_MACROS, getLastUsedMacro, getMacro, getMacros, getReplayPlan, setLastUsedMacro, setReplayPlan } from './party/MacroConfig'
import { CombatantStatus, elementForId } from './abilities/StatusEffects'
import type { AbilityCastPresenter } from './vfx/AbilityCastPresenter'
import type { VFXSystem, VFXHandle } from './vfx/VFXSystem'
import { isPhysicalAbility } from './vfx/AbilityVFXTable'
import { rumble } from './Haptics'
import { FONTS } from './Fonts'

type ActiveInputMode = 'touch' | 'gamepad' | 'keyboard' | 'mouse'

/**
 * 'player-turn' = party command phase (waiting for input), 'resolving' =
 * actions playing out (either side), 'ended' = victory / defeat / peace.
 */
type BattlePhase = 'player-turn' | 'resolving' | 'ended'

/**
 * Command input per party member: pick an action (left/right + confirm), then
 * — when it needs one — a target (an enemy, or a party member for heals and
 * items). Each row ends with a "Back" slot, and L / gamepad B / touch B steps
 * back one layer: target → ring (ITM/ABL) → action bar → previous member.
 */
type PendingTargetCommand = { kind: 'attack' } | { kind: 'talk' } | { kind: 'ability'; id: string } | { kind: 'item'; id: string }

/** One queued action (party command or enemy attack). */
interface BattleCommand {
  actorId: string
  kind: 'attack' | 'ability' | 'item' | 'guard' | 'talk' | 'escape'
  /** Ability or item id. */
  ref?: string
  /** Enemy NPC id, or a party member id for heals / items. */
  targetId?: string
}

/**
 * What the Auto menu keeps doing every round until L / B / right click cancels it.
 *  replay   — the party's last hand-picked round (carries across battles)
 *  auto-act — each member picks for itself (revive → heal → strongest ability → ATK)
 *  plan     — a round pre-selected with Set-Actions
 *  macro    — a Deep Menu macro
 */
type AutoMode = { kind: 'replay' } | { kind: 'auto-act' } | { kind: 'plan'; plan: PartyPlan } | { kind: 'macro'; index: number }

const AUTO_MENU = ['replay', 'auto-act', 'set-actions', 'macros'] as const
type AutoMenuItem = typeof AUTO_MENU[number]
const AUTO_MENU_LABEL: Record<AutoMenuItem, string> = {
  'replay': '⟲ Replay',
  'auto-act': '✦ Auto-Act',
  'set-actions': '✎ Set-Actions',
  'macros': '🎛 Macros',
}

/** The Phoenix Down is the one item that works on a fallen party member. */
const REVIVE_ITEM = 'phoenix_down'
/** PlayerController positions are the capsule centre; NPC positions are the feet. */
const PLAYER_HALF_HEIGHT = 0.9

/** Battle re-staging (stageClusterBattlePositions): clear-ground search tuning. */
const STAGING = {
  /** Highest ground step from the fight's floor a slot may stand on (m). */
  maxStep: 0.8,
  /** Ground probes start this far above the floor (m). */
  probeUp: 1.5,
  /** Line-of-sight probes run at this height above the ground (m). */
  eyeHeight: 1.2,
  /** Free distance the battle shots need around the fighters (m). */
  cameraRoom: 4.5,
  /** Layout-centre shifts tried, in 8 directions each (m). */
  shifts: [2.5, 5],
  /** Axis turns tried (degrees), smallest first. */
  turns: [0, 30, -30, 60, -60, 90, -90, 135, -135, 180],
  shiftCost: 0.15,
  turnCost: 0.1,
} as const

interface StagingLayout {
  mid: THREE.Vector3
  axis: THREE.Vector3
  right: THREE.Vector3
  player: THREE.Vector3
  allies: THREE.Vector3[]
  enemies: THREE.Vector3[]
}
const ELEMENT_RING_COLORS: Record<Element, number> = {
  earth: 0xd9a85b, water: 0x6fc8ff, fire: 0xff7a3d, wind: 0xb9f27a, neutral: 0xeeeeff,
}

export class BattleSystem {
  private npcSystem: NPCSystem
  private aiSystem: NPCAISystem
  private charAnimSystem: CharacterAnimationSystem
  private scene: THREE.Scene | null = null
  private cameraManager: CameraManager | null = null
  private playerController: PlayerController | null = null
  private dialogueManager: DialogueManager | null = null
  private soundSystem: SoundSystem | null = null
  /** Current moon phase → battle theme (MoonCycle). */
  private moonPhaseSource: (() => MoonPhase) | null = null
  private itemSystem: ItemSystem | null = null
  private inventoryDisplay: InventoryDisplay | null = null
  private animSync: BattleAnimSync | null = null

  private isActive = false
  private activeNpcId: string | null = null
  private nearestBattleNpc: string | null = null
  private phase: BattlePhase = 'player-turn'
  private highlightedActionIndex = 0
  private promptVisible = false
  private playerStats: PlayerStatsSystem | null = null
  /** Fallback HP store used only if no PlayerStatsSystem has been attached. */
  private localPlayerHP = 30
  private readonly localMaxPlayerHP = 30
  /** HP of the focused enemy (mirrors clusterHPs). */
  private enemyHP = 18
  /** Per-enemy max HP (by NPC class, ENEMY_STATS). */
  private enemyMaxHP: Map<string, number> = new Map()
  private statusText = 'Choose an action.'

  // ── Party-vs-party turns (docs/PARTY_AND_TURNS.md) ──
  private partyRoster: PartyRoster | null = null
  /** Party member ids in this battle ('player' + travelling allies). */
  private partyIds: string[] = ['player']
  /** Staged party positions (player: capsule centre, allies: feet). */
  private partyPositions: Map<string, THREE.Vector3> = new Map()
  private allyStatus: Map<string, CombatantStatus> = new Map()
  private initiative: 'party' | 'enemy' = 'party'
  private round = 0
  private roundSides: Array<'party' | 'enemy'> = []
  private sideIndex = 0
  /** Living party members in command order (fastest first). */
  private commandOrder: string[] = []
  private commandIndex = 0
  private queuedCommands: BattleCommand[] = []
  /** Members who chose Guard (halved damage until their next action). */
  private guarding = new Set<string>()
  /** The first round starts once the opening cinematic finishes. */
  private roundPending = false
  /** Bumped per battle so stale async action chains stop. */
  private battleToken = 0
  private actingId: string | null = null
  private actingTargetId: string | null = null
  /** Set by a basic attack that missed; runQueue turns it into lost turns. */
  private lastActionMissed = false
  /** Running dodge tweens, cancelled by a newer dodge or leaving battle. */
  private dodgeTokens = new Map<string, number>()
  /** Rapid-tap skip: fast-forward the rest of the side's actions. */
  private fastForward = false
  private defeatedThisBattle = 0
  private introShown = false
  private targetMode: 'enemy' | 'ally' = 'enemy'
  private targetSlots: string[] = []
  private allyMarker: (VFXHandle & { moveTo(p: THREE.Vector3, seconds?: number): void }) | null = null
  /** Auto menu layer (J / X / AUT icon): the mode list, or the nested macro list. */
  private autoMenu: null | 'root' | 'macros' = null
  private autoMenuCursor = 0
  private macroCursor = 0
  /** The repeating Auto mode (null = manual commands). */
  private autoMode: AutoMode | null = null
  private autoTimer: number | null = null
  /** Set-Actions: the command UI fills a plan instead of executing on the last member. */
  private planning = false
  /** This round's commands came from an Auto mode (not recorded for Replay). */
  private roundAuto = false
  private popupLayer: HTMLDivElement | null = null
  private bannerEl: HTMLDivElement | null = null
  private partyPanel: HTMLDivElement | null = null
  /** Ground height sampler (staging allies on uneven ground). */
  private groundAt: ((x: number, z: number, probeY: number) => number) | null = null
  private waterAt: ((x: number, z: number) => number | null) | null = null
  private restage = true
  private stagingReport = 'no battle staged yet'
  /** Fired when an enemy falls (quest counters, e.g. Sol's task). */
  private onEnemyDefeated: ((npcId: string, npcClass: NPCClass) => void) | null = null

  // ── Cluster (multi-NPC) support ──
  private clusterNpcIds: string[] = []
  private selectedClusterIndex = 0
  private clusterPositions: Map<string, THREE.Vector3> = new Map()
  private clusterOriginalPositions: Map<string, THREE.Vector3> = new Map()
  private clusterHPs: Map<string, number> = new Map()
  /** Horizontal spacing between cluster NPCs in battle staging (world units). */
  private readonly clusterSpacing = 2.5
  /** Horizontal spacing between party members in battle staging. */
  private readonly partySpacing = 2.2

  private readonly interactionRange = 3.5
  private readonly hostileAutoTriggerRange = 1.85
  private readonly recentBattleCooldownMs = 3000
  private readonly postDialogueAutoTriggerGraceMs = 3000
  private hostileAutoTriggerSuppressedUntil = 0

  /** Standard distance between combatants in battle (world units). */
  private readonly battleStandingDistance = 8
  /** Strike range — how close the player teleports to the enemy for an attack. */
  private readonly strikeRange = 0.8

  /** The player's fixed battle position (set during staging). */
  private battlePlayerPos: THREE.Vector3 | null = null
  /** The enemy's fixed battle position (set during staging). */
  private battleEnemyPos: THREE.Vector3 | null = null

  /** True while an attack camera sequence is playing (blocks input). */
  private attackSequencePlaying = false
  private stagedPlayerStartPosition: THREE.Vector3 | null = null
  /** Counts rapid taps during a blocked sequence — skip after threshold. */
  private skipTapCount = 0
  private readonly skipTapThreshold = 3

  private boundKeyDown: ((e: KeyboardEvent) => void) | null = null
  private onPauseRequest: (() => void) | null = null

  private overlayRoot: HTMLDivElement | null = null
  private overlayTopBox: HTMLDivElement | null = null
  private overlayPrompt: HTMLDivElement | null = null
  private overlayPanel: HTMLDivElement | null = null
  private overlayTitle: HTMLDivElement | null = null
  private overlayHP: HTMLDivElement | null = null
  private overlayHPText: HTMLDivElement | null = null
  private overlayStatus: HTMLDivElement | null = null
  private overlayChoices: HTMLDivElement | null = null
  private inputMode: ActiveInputMode = 'keyboard'
  private pendingScriptedBattleNpcId: string | null = null

  /** Tuned live in the Battle tab of the debug GUI. */
  public victoryParams = {
    titleDuration: 3,
    fadeDuration: 0.65,
    expPerEnemy: 25,
    expForNextLevel: 100,
  }
  private experience = 0
  private playerLevel = 1
  private victoryActive = false
  private victoryOverlay: HTMLDivElement | null = null
  private victorySavedVisibility: Map<string, boolean> = new Map()
  private victorySavedBackground: THREE.Color | THREE.Texture | null = null
  private victoryAmbient: THREE.AmbientLight | null = null
  private victoryTimer: number | null = null
  private setOceanVisible: ((visible: boolean) => void) | null = null


  /** Game Over presentation: death anim → slow camera spin → white fade → GAME OVER → restart. */
  private gameOverActive = false
  private gameOverOverlay: HTMLDivElement | null = null
  private gameOverSpinHandle: number | null = null

  /** Enemy HP/stats stay hidden until a special condition is met (currently: using Guard once). */
  private enemyStatsRevealed = false

  // ── Abilities (see docs/ABILITY_SYSTEM.md) ──
  private abilitySystem: AbilitySystem | null = null
  private selectStep: 'action' | 'target' = 'action'
  private pendingTarget: PendingTargetCommand | null = null
  /** Index into clusterNpcIds; === clusterNpcIds.length means the Back slot. */
  private targetCursor = 0
  /** Per-enemy statuses/stages for the current battle. */
  private enemyStatus: Map<string, CombatantStatus> = new Map()
  /** Field abilities (Cloak/Sand/Avoid) scale or disable hostile auto-engagement. */
  private encounterConcealed = false
  private encounterRateMultiplier = 1

  /** Delegates to the shared PlayerStatsSystem when attached, so HP persists across battles/exploration. */
  private get playerHP(): number {
    return this.playerStats ? this.playerStats.getHP() : this.localPlayerHP
  }
  private set playerHP(value: number) {
    if (this.playerStats) this.playerStats.setHP(value)
    else this.localPlayerHP = value
  }
  private get maxPlayerHP(): number {
    return this.playerStats ? this.playerStats.getMaxHP() : this.localMaxPlayerHP
  }

  private menuActions: BattleActionDef[] = getBattleActionOrder().map(id => BATTLE_ACTION_DEFS[id])

  constructor(
    npcSystem: NPCSystem,
    aiSystem: NPCAISystem,
    charAnimSystem: CharacterAnimationSystem,
  ) {
    this.npcSystem = npcSystem
    this.aiSystem = aiSystem
    this.charAnimSystem = charAnimSystem
    this.buildOverlayUI()
  }

  setScene(scene: THREE.Scene): void {
    this.scene = scene
  }

  setPlayerStats(stats: PlayerStatsSystem): void {
    this.playerStats = stats
  }

  setOceanVisibility(setVisible: (visible: boolean) => void): void {
    this.setOceanVisible = setVisible
  }

  setCameraManager(cam: CameraManager): void {
    this.cameraManager = cam
  }

  setPlayerController(playerController: PlayerController): void {
    this.playerController = playerController
  }

  setDialogueManager(dialogueManager: DialogueManager): void {
    this.dialogueManager = dialogueManager
  }

  setMoonPhaseSource(source: () => MoonPhase): void {
    this.moonPhaseSource = source
  }

  setSoundSystem(soundSystem: SoundSystem): void {
    this.soundSystem = soundSystem
  }

  setItemSystem(itemSystem: ItemSystem): void {
    this.itemSystem = itemSystem
  }

  setInventoryDisplay(inventoryDisplay: InventoryDisplay): void {
    this.inventoryDisplay = inventoryDisplay
  }

  setAnimSync(sync: BattleAnimSync): void {
    this.animSync = sync
  }

  setAbilitySystem(abilities: AbilitySystem): void {
    this.abilitySystem = abilities
  }

  setPartyRoster(roster: PartyRoster): void {
    this.partyRoster = roster
  }

  setGroundSampler(fn: (x: number, z: number, probeY: number) => number): void {
    this.groundAt = fn
  }

  /** Water surface height at (x, z), or null on land (battle staging avoids water). */
  setWaterSampler(fn: (x: number, z: number) => number | null): void {
    this.waterAt = fn
  }

  /** Re-staging: move the fight to clear ground when it starts against a wall (console battleRestage). */
  get restageEnabled(): boolean { return this.restage }
  set restageEnabled(on: boolean) { this.restage = on }

  /** Last staging decision, for the console. */
  getStagingReport(): string { return this.stagingReport }

  setEnemyDefeatedListener(fn: (npcId: string, npcClass: NPCClass) => void): void {
    this.onEnemyDefeated = fn
  }

  /** 'start' right before staging, 'end' after the party is restored (field leader swap uses it). */
  private lifecycleListeners: Array<(phase: 'start' | 'end') => void> = []
  onBattleLifecycle(fn: (phase: 'start' | 'end') => void): void {
    this.lifecycleListeners.push(fn)
  }
  private emitLifecycle(phase: 'start' | 'end'): void {
    for (const l of this.lifecycleListeners) {
      try { l(phase) } catch (err) { console.error('⚔️ battle lifecycle listener failed', err) }
    }
  }

  /** Cast / shot / item choreography + VFX (shared with the field loop). */
  setCastPresenter(presenter: AbilityCastPresenter, vfx: VFXSystem): void {
    this.castPresenter = presenter
    this.vfx = vfx
  }

  private castPresenter: AbilityCastPresenter | null = null
  private vfx: VFXSystem | null = null
  private targetMarker: (VFXHandle & { moveTo(p: THREE.Vector3, seconds?: number): void }) | null = null
  /** Seconds the camera holds on a defeated enemy (tunable from the debug panel). */
  public deathHoldSeconds = 1.1

  /** Cloak / Sand conceal the player; Avoid scales the hostile engage range. */
  setEncounterModifiers(concealed: boolean, rateMultiplier: number): void {
    this.encounterConcealed = concealed
    this.encounterRateMultiplier = Math.max(0, rateMultiplier)
  }

  setPauseCallback(fn: () => void): void {
    this.onPauseRequest = fn
  }

  suppressHostileAutoTrigger(durationMs: number = this.postDialogueAutoTriggerGraceMs): void {
    this.hostileAutoTriggerSuppressedUntil = Math.max(
      this.hostileAutoTriggerSuppressedUntil,
      performance.now() + durationMs,
    )
  }

  setInputMode(mode: ActiveInputMode): void {
    this.inputMode = mode
    this.applyOverlayLayout()
    if (this.promptVisible && this.nearestBattleNpc) {
      this.showPromptOverlay(this.getEngagePromptText(this.nearestBattleNpc))
    }
    if (this.isActive) {
      this.renderBattleOverlay()
    }
  }

  enable(): void {
    if (this.boundKeyDown) return
    this.boundKeyDown = (e: KeyboardEvent) => this.handleKey(e)
    document.addEventListener('keydown', this.boundKeyDown)
  }

  disable(): void {
    if (this.boundKeyDown) {
      document.removeEventListener('keydown', this.boundKeyDown)
      this.boundKeyDown = null
    }
    this.leaveBattle(false)
    this.hidePromptOverlay()
  }

  update(playerPosition: THREE.Vector3): void {
    this.reconcileInputLock()

    if (this.dialogueManager?.isDialogueActive()) {
      this.clearPromptState()
      return
    }
    // Don't start new battles while camera is fading between modes
    if (this.cameraManager?.isFading()) return

    if (this.isActive) {
      if (this.roundPending && !this.isOpeningCinematicPlaying() && this.phase !== 'ended') {
        this.roundPending = false
        this.beginRound()
      }
      this.syncBattleFacing()
      return
    }

    const nearbyNPCs = this.npcSystem.getNPCsInRadius(playerPosition, this.interactionRange)
      .filter(npc => !this.npcSystem.isFriendly(npc.id))
      .filter(npc => !this.npcSystem.isInteractionOnCooldown(npc.id))
      .filter(npc => this.aiSystem.getBehaviour(npc.id) !== 'flee')

    let closest: NPCInstance | null = null
    let closestDist = Infinity
    for (const npc of nearbyNPCs) {
      const dist = npc.position.distanceTo(playerPosition)
      if (dist < closestDist) {
        closest = npc
        closestDist = dist
      }
    }

    this.nearestBattleNpc = closest?.id ?? null
    if (closest) {
      const promptText = this.getEngagePromptText(closest.id)
      if (!this.promptVisible || this.overlayPrompt?.textContent !== promptText) {
        this.showPromptOverlay(promptText)
      }
    } else {
      this.clearPromptState()
    }

    const hostileAutoTriggerSuppressed = performance.now() < this.hostileAutoTriggerSuppressedUntil
      || this.encounterConcealed || this.encounterRateMultiplier <= 0
    const hostileRed = hostileAutoTriggerSuppressed
      ? undefined
      : this.npcSystem.getNPCsInRadius(playerPosition, this.hostileAutoTriggerRange * Math.min(1, this.encounterRateMultiplier))
      .filter(npc => npc.npcClass === 'red')
      .filter(npc => this.npcSystem.isHostile(npc.id))
      .filter(npc => !this.npcSystem.isInteractionOnCooldown(npc.id))
      .find(npc => this.aiSystem.getBehaviour(npc.id) !== 'flee')

    if (hostileRed) {
      this.startBattle(hostileRed.id, 'enemy')
    }
  }

  isBattleActive(): boolean {
    return this.isActive
  }

  getActiveNpcId(): string | null {
    return this.activeNpcId
  }

  public getPlayerHP(): number { return this.playerHP }
  public getMaxPlayerHP(): number { return this.maxPlayerHP }
  public getPlayerLevel(): number { return this.playerLevel }
  public getExperience(): number { return this.experience }
  /** Save restore / new game. */
  public setProgress(level: number, experience: number): void {
    this.playerLevel = Math.max(1, Math.floor(level))
    this.experience = Math.max(0, Math.floor(experience))
  }
  public getExpForNextLevel(): number { return this.victoryParams.expForNextLevel }

  public isEnemyStatsRevealed(): boolean { return this.enemyStatsRevealed }
  public setEnemyStatsRevealed(revealed: boolean): void {
    this.enemyStatsRevealed = revealed
    if (this.isActive) this.renderBattleOverlay()
  }

  handleAttackButton(source: InputTraceSource = 'system'): boolean {
    if (this.isActive) {
      // In battle the fight button (L / gamepad B / touch B) is "back one layer".
      return this.handleBackInput(source)
    }
    if (this.dialogueManager?.isDialogueActive()) {
      traceInputCommand({ source, target: 'battle', command: 'engage', result: 'blocked', details: { reason: 'dialogue-active' } })
      return false
    }
    if (this.cameraManager?.isFading()) {
      traceInputCommand({ source, target: 'battle', command: 'engage', result: 'blocked', details: { reason: 'camera-fading' } })
      return false
    }
    if (this.cameraManager?.isInDialogueMode()) {
      traceInputCommand({ source, target: 'battle', command: 'engage', result: 'blocked', details: { reason: 'camera-dialogue-mode' } })
      return false
    }
    if (this.cameraManager?.isInBattleMode()) {
      traceInputCommand({ source, target: 'battle', command: 'engage', result: 'blocked', details: { reason: 'camera-battle-mode' } })
      return false
    }

    const candidate = this.npcSystem.getNPCsInRadius(
      this.playerController?.getPosition() ?? new THREE.Vector3(),
      this.interactionRange,
    )
      .filter(npc => !this.npcSystem.isFriendly(npc.id))
      .filter(npc => !this.npcSystem.isInteractionOnCooldown(npc.id))
      .filter(npc => this.aiSystem.getBehaviour(npc.id) !== 'flee')
      .sort((a, b) => {
        const playerPos = this.playerController?.getPosition() ?? new THREE.Vector3()
        return a.position.distanceToSquared(playerPos) - b.position.distanceToSquared(playerPos)
      })[0]

    if (!candidate) {
      traceInputCommand({ source, target: 'battle', command: 'engage', result: 'ignored', details: { reason: 'no-nearby-battle-npc' } })
      return false
    }
    traceInputCommand({ source, target: 'battle', command: 'engage', result: 'consumed', details: { npcId: candidate.id } })
    return this.startBattle(candidate.id, 'player')
  }

  startScriptedBattle(npcId: string): boolean {
    if (this.dialogueManager?.isDialogueActive() || this.cameraManager?.isInDialogueMode() || this.cameraManager?.isFading()) {
      this.pendingScriptedBattleNpcId = npcId
      return true
    }
    return this.startBattle(npcId, 'player')
  }

  consumePendingScriptedBattle(npcId: string): boolean {
    if (this.pendingScriptedBattleNpcId !== npcId) return false
    this.pendingScriptedBattleNpcId = null
    return this.startBattle(npcId, 'player')
  }

  handleConfirmActionButton(source: InputTraceSource = 'system'): boolean {
    if (this.gameOverActive) {
      this.restartGame()
      return true
    }
    if (!this.isActive) {
      traceInputCommand({ source, target: 'battle', command: 'confirm', result: 'ignored' })
      return false
    }
    if (this.inventoryDisplay?.isInventoryActive()) {
      // Quick menu owns confirm while open — don't fall through to the battle menu's highlighted action.
      const consumed = this.inventoryDisplay.handleConfirmInput()
      traceInputCommand({ source, target: 'battle', command: 'confirm', result: consumed ? 'consumed' : 'ignored', details: { reason: 'quick-menu-active' } })
      return consumed
    }
    if (this.victoryActive) return true
    if (this.phase === 'ended') {
      traceInputCommand({ source, target: 'battle', command: 'confirm', result: 'executed', details: { phase: this.phase } })
      this.leaveBattle(true)
      return true
    }

    if (this.phase !== 'player-turn' || this.isCommandInputBlocked()) {
      return this.executeBattleCommand(this.menuActions[this.highlightedActionIndex]?.id ?? 'attack', source)
    }
    if (this.autoMenu) {
      this.pickAutoMenu(this.autoMenu === 'root' ? this.autoMenuCursor : this.macroCursor, source)
      return true
    }
    if (this.selectStep === 'target') return this.confirmTarget(source)

    const action = this.menuActions[this.highlightedActionIndex]
    if (!action) return true

    return this.executeBattleCommand(action.id, source)
  }

  public handleConfirmInput(source: InputTraceSource = 'system'): boolean {
    return this.handleConfirmActionButton(source)
  }

  /**
   * Left/right in battle: moves the action highlight, or — while choosing a
   * target — cycles the enemies plus the trailing Back slot.
   */
  public handleHorizontalInput(dir: number, source: InputTraceSource = 'system'): boolean {
    if (!this.isActive || this.phase === 'ended') return false
    if (this.selectStep === 'target') return this.cycleTarget(dir, source)
    return this.handleNavigateInput(dir, source)
  }

  public isSelectingTarget(): boolean {
    return this.isActive && this.selectStep === 'target'
  }

  // ══════════════════════════════════════════════════════════════════════════
  // TARGET SELECTION (enemies or party members) + command entry
  // ══════════════════════════════════════════════════════════════════════════

  /** 'enemy' / 'ally' → ask which; 'none' → the ability picks its own targets. */
  private targetModeFor(cmd: PendingTargetCommand): 'enemy' | 'ally' | 'none' {
    if (cmd.kind === 'attack' || cmd.kind === 'talk') return 'enemy'
    if (cmd.kind === 'item') return 'ally'
    const mode = this.abilitySystem?.getDefinition(cmd.id)?.battle?.target ?? 'enemy'
    if (mode === 'enemy') return 'enemy'
    if (mode === 'ally' || mode === 'fallen-ally') return 'ally'
    return 'none'
  }

  private targetSlotsFor(cmd: PendingTargetCommand, mode: 'enemy' | 'ally'): string[] {
    if (mode === 'enemy') return [...this.clusterNpcIds]
    if (cmd.kind === 'ability' && this.abilitySystem?.getDefinition(cmd.id)?.battle?.target === 'fallen-ally') {
      return this.partyIds.filter(id => this.isDownId(id))
    }
    if (cmd.kind === 'item' && cmd.id === REVIVE_ITEM) return [...this.partyIds]
    return this.livingParty()
  }

  /** Queue `cmd` for the current member now, or first ask who it targets. */
  private beginTargetedCommand(cmd: PendingTargetCommand): void {
    const actor = this.currentMemberId()
    if (!actor) return
    const mode = this.targetModeFor(cmd)
    if (mode === 'none') {
      this.commitCommand(this.toBattleCommand(actor, cmd, undefined))
      return
    }
    const slots = this.targetSlotsFor(cmd, mode)
    if (slots.length === 0) {
      this.statusText = mode === 'ally' ? 'No one to use that on.' : 'No target.'
      this.soundSystem?.playUISfx('dud')
      this.renderBattleOverlay()
      return
    }
    if (slots.length === 1) {
      this.commitCommand(this.toBattleCommand(actor, cmd, slots[0]))
      return
    }
    this.selectStep = 'target'
    this.pendingTarget = cmd
    this.targetMode = mode
    this.targetSlots = slots
    if (mode === 'enemy') {
      this.targetCursor = Math.max(0, slots.indexOf(this.activeNpcId ?? ''))
      if (this.cameraManager?.isInBattleMode()) this.cameraManager.getBattleCameraController().tweenTo('targetReaction', 0.35)
    } else {
      // Heals start on whoever is hurt the most; revives on the first fallen member.
      const sorted = [...slots].sort((a, b) => this.hpRatio(a) - this.hpRatio(b))
      this.targetCursor = Math.max(0, slots.indexOf(sorted[0]))
      this.syncAllyMarker()
    }
    this.statusText = `${this.describePendingTarget(cmd)} — choose a target.`
    this.renderBattleOverlay()
  }

  private describePendingTarget(cmd: PendingTargetCommand): string {
    if (cmd.kind === 'attack') return 'Attack'
    if (cmd.kind === 'talk') return 'Talk'
    if (cmd.kind === 'item') {
      const def = this.itemSystem?.getDefinition(cmd.id)
      return def ? `${def.icon} ${def.name}` : 'Item'
    }
    const def = this.abilitySystem?.getDefinition(cmd.id)
    return def ? `${def.icon} ${def.name}` : 'Ability'
  }

  private cycleTarget(dir: number, source: InputTraceSource): boolean {
    const slots = this.targetSlots.length + 1
    this.targetCursor = (this.targetCursor + dir + slots) % slots
    if (this.targetMode === 'enemy' && this.targetCursor < this.targetSlots.length) {
      this.selectedClusterIndex = Math.max(0, this.clusterNpcIds.indexOf(this.targetSlots[this.targetCursor]))
      this.updateBattleTarget(true)
    }
    if (this.targetMode === 'ally') this.syncAllyMarker()
    this.soundSystem?.playUISfx('hover')
    this.renderBattleOverlay()
    traceInputCommand({ source, target: 'battle', command: dir > 0 ? 'target-right' : 'target-left', result: 'consumed', details: { cursor: this.targetCursor } })
    return true
  }

  private confirmTarget(source: InputTraceSource): boolean {
    const cmd = this.pendingTarget
    const actor = this.currentMemberId()
    if (!cmd || !actor || this.targetCursor >= this.targetSlots.length) {
      traceInputCommand({ source, target: 'battle', command: 'target-back', result: 'executed' })
      this.stepBackFromTarget()
      return true
    }
    const targetId = this.targetSlots[this.targetCursor]
    if (this.targetMode === 'enemy') {
      this.selectedClusterIndex = Math.max(0, this.clusterNpcIds.indexOf(targetId))
      this.updateBattleTarget()
    }
    this.exitTargetSelect()
    traceInputCommand({ source, target: 'battle', command: 'target-confirm', result: 'executed', details: { targetId } })
    this.commitCommand(this.toBattleCommand(actor, cmd, targetId))
    return true
  }

  private exitTargetSelect(): void {
    this.selectStep = 'action'
    this.pendingTarget = null
    this.targetSlots = []
    this.allyMarker?.stop()
    this.allyMarker = null
  }

  /** Leave target select; an ability / item picked from a ring returns to that ring. */
  private stepBackFromTarget(): void {
    const cmd = this.pendingTarget
    this.exitTargetSelect()
    if (cmd?.kind === 'ability') { this.openBattleQuickMenu('abilities'); return }
    if (cmd?.kind === 'item') { this.openBattleQuickMenu('items'); return }
    this.statusText = this.commandPrompt()
    this.cameraManager?.battleCutTo('attackerFocus')
    this.renderBattleOverlay()
  }

  /** Green ground ring under the party member being chosen for a heal / item. */
  private syncAllyMarker(): void {
    const id = this.targetSlots[this.targetCursor]
    const pos = id && this.selectStep === 'target' && this.targetMode === 'ally' ? this.feetOf(id) : null
    if (!pos || !this.vfx) { this.allyMarker?.stop(); this.allyMarker = null; return }
    if (!this.allyMarker || this.allyMarker.done) {
      this.allyMarker = this.vfx.targetMarker(pos, { color: 0x7dffb0, color2: 0xfffbe0 }, 0.9)
      return
    }
    this.allyMarker.moveTo(pos, 0.25)
  }

  private toBattleCommand(actorId: string, cmd: PendingTargetCommand, targetId: string | undefined): BattleCommand {
    switch (cmd.kind) {
      case 'attack': return { actorId, kind: 'attack', targetId }
      case 'talk': return { actorId, kind: 'talk', targetId }
      case 'item': return { actorId, kind: 'item', ref: cmd.id, targetId }
      case 'ability': return { actorId, kind: 'ability', ref: cmd.id, targetId }
    }
  }

  /**
   * L / gamepad B / touch B during battle — step back one menu layer:
   * target → ring (or action bar) · ring → action bar · macro picker → action bar ·
   * action bar → the previous party member's command (popped from the queue).
   */
  public handleBackInput(source: InputTraceSource = 'system'): boolean {
    if (!this.isActive || this.phase === 'ended' || this.victoryActive) return false
    if (this.autoMode) {
      this.stopAuto()
      traceInputCommand({ source, target: 'battle', command: 'back', result: 'executed', details: { layer: 'auto-off' } })
      return true
    }
    if (this.inventoryDisplay?.isInventoryActive()) {
      const consumed = this.inventoryDisplay.handleBackInput()
      traceInputCommand({ source, target: 'battle', command: 'back', result: consumed ? 'executed' : 'ignored', details: { layer: 'ring' } })
      return consumed
    }
    if (this.autoMenu) {
      this.autoMenu = this.autoMenu === 'macros' ? 'root' : null
      this.soundSystem?.playUISfx('menuClose')
      this.statusText = this.autoMenu ? 'Auto — choose how the party fights.' : this.commandPrompt()
      this.renderBattleOverlay()
      return true
    }
    if (this.selectStep === 'target') {
      traceInputCommand({ source, target: 'battle', command: 'back', result: 'executed', details: { layer: 'target' } })
      this.soundSystem?.playUISfx('menuClose')
      this.stepBackFromTarget()
      return true
    }
    if (this.planning && this.phase === 'player-turn' && this.commandIndex === 0) {
      // Back on the first member leaves Set-Actions
      this.planning = false
      this.queuedCommands = []
      this.soundSystem?.playUISfx('menuClose')
      this.flashBanner('Set-Actions cancelled')
      this.promptMember()
      return true
    }
    if (this.phase === 'player-turn' && this.commandIndex > 0) {
      this.commandIndex--
      this.queuedCommands.pop()
      this.soundSystem?.playUISfx('menuClose')
      this.promptMember()
      traceInputCommand({ source, target: 'battle', command: 'back', result: 'executed', details: { layer: 'previous-member' } })
      return true
    }
    traceInputCommand({ source, target: 'battle', command: 'back', result: 'ignored', details: { layer: 'actions' } })
    this.soundSystem?.playUISfx('dud')
    return true
  }

  public handleNavigateInput(dir: number, source: InputTraceSource = 'system'): boolean {
    const blocked = this.isCommandInputBlocked()
    if (!this.isActive || this.phase !== 'player-turn' || blocked) {
      traceInputCommand({
        source,
        target: 'battle',
        command: dir < 0 ? 'navigate-up' : 'navigate-down',
        result: blocked ? 'blocked' : 'ignored',
        details: { isActive: this.isActive, phase: this.phase, attackSequencePlaying: this.attackSequencePlaying, battleCameraBusy: this.isBattleCameraBusy() }
      })
      return false
    }
    if (this.autoMenu === 'root') {
      this.autoMenuCursor = (this.autoMenuCursor + dir + AUTO_MENU.length + 1) % (AUTO_MENU.length + 1)
      this.soundSystem?.playUISfx('hover')
      this.renderBattleOverlay()
      return true
    }
    if (this.autoMenu === 'macros') {
      this.macroCursor = (this.macroCursor + dir + MAX_MACROS + 1) % (MAX_MACROS + 1)
      this.soundSystem?.playUISfx('hover')
      this.renderBattleOverlay()
      return true
    }
    this.cycleChoice(dir)
    traceInputCommand({
      source,
      target: 'battle',
      command: dir < 0 ? 'navigate-up' : 'navigate-down',
      result: 'consumed',
      details: { highlightedActionIndex: this.highlightedActionIndex, actionId: this.menuActions[this.highlightedActionIndex]?.id ?? null }
    })
    return true
  }

  public handleDirectActionInput(actionId: BattleActionId, source: InputTraceSource = 'system'): boolean {
    if (!this.isActive) {
      const consumed = actionId === 'attack' ? this.handleAttackButton(source) : false
      if (!consumed && actionId !== 'attack') {
        traceInputCommand({ source, target: 'battle', command: actionId, result: 'ignored', details: { reason: 'battle-inactive' } })
      }
      return consumed
    }
    return this.executeBattleCommand(actionId, source)
  }

  handleMenuAction(actionId: BattleActionId, source: InputTraceSource = 'system'): boolean {
    return this.executeBattleCommand(actionId, source)
  }

  private executeBattleCommand(actionId: BattleActionId, source: InputTraceSource = 'system'): boolean {
    if (!this.isActive) {
      traceInputCommand({ source, target: 'battle', command: actionId, result: 'ignored' })
      return false
    }
    if (this.phase === 'ended') {
      traceInputCommand({ source, target: 'battle', command: actionId, result: 'executed', details: { phase: this.phase } })
      this.leaveBattle(true)
      return true
    }

    if (this.phase === 'resolving' || this.isCommandInputBlocked()) {
      // Rapid taps fast-forward the actions playing out.
      this.skipTapCount++
      if (this.skipTapCount >= this.skipTapThreshold) {
        this.skipBattleSequence(true)
        traceInputCommand({ source, target: 'battle', command: actionId, result: 'executed', details: { skipped: true, taps: this.skipTapCount } })
        this.skipTapCount = 0
        return true
      }
      traceInputCommand({
        source, target: 'battle', command: actionId, result: 'blocked',
        details: { attackSequencePlaying: this.attackSequencePlaying, battleCameraBusy: this.isBattleCameraBusy(), phase: this.phase, skipTapCount: this.skipTapCount },
      })
      return true
    }

    const actor = this.currentMemberId()
    if (!actor) return true
    if (!this.actionsFor(actor).some(d => d.id === actionId)) {
      this.soundSystem?.playUISfx('dud')
      return true
    }

    traceInputCommand({ source, target: 'battle', command: actionId, result: 'executed', details: { phase: this.phase, actor } })

    switch (actionId) {
      case 'attack':
        this.beginTargetedCommand({ kind: 'attack' })
        return true
      case 'ability':
        this.performAbilityAction()
        return true
      case 'guard':
        this.commitCommand({ actorId: actor, kind: 'guard' })
        return true
      case 'escape':
        this.commitCommand({ actorId: actor, kind: 'escape' })
        return true
      case 'item':
        this.performItemAction()
        return true
      case 'talk':
        this.beginTargetedCommand({ kind: 'talk' })
        return true
      case 'macro':
        this.openAutoMenu()
        return true
    }
    return false
  }

  /** ESC: queued like any other command; resolves at the Player's speed slot. */
  handleEscapeInput(source: InputTraceSource = 'system'): boolean {
    if (!this.isActive || this.phase !== 'player-turn') {
      traceInputCommand({ source, target: 'battle', command: 'escape', result: 'ignored' })
      return false
    }
    return this.executeBattleCommand('escape', source)
  }

  private startBattle(npcId: string, trigger: 'player' | 'enemy'): boolean {
    if (this.isActive || this.dialogueManager?.isDialogueActive()) return false

    const npc = this.npcSystem.getNPC(npcId)
    if (!npc || !this.playerController || this.npcSystem.isFriendly(npcId)) return false

    // ── Form cluster: nearby same-class NPCs join, others flee ──
    this.clusterNpcIds = this.aiSystem.formCluster(npcId, 'battle')
    this.selectedClusterIndex = 0
    this.exitTargetSelect()
    this.clusterPositions.clear()
    this.clusterOriginalPositions.clear()
    this.clusterHPs.clear()
    this.enemyMaxHP.clear()
    this.enemyStatus.clear()
    for (const id of this.clusterNpcIds) {
      const n = this.npcSystem.getNPC(id)
      if (n) this.clusterOriginalPositions.set(id, n.position.clone())
      const maxHP = this.enemyStatsFor(id).maxHP
      this.enemyMaxHP.set(id, maxHP)
      this.clusterHPs.set(id, maxHP)
      this.enemyStatus.set(id, new CombatantStatus())
    }
    // Field-only timed effects (Hover, Sand, Cloak…) end when combat begins.
    this.abilitySystem?.endAllTimed()

    // ── Party: the Player plus every travelling ally ──
    this.syncPartyMembers()
    this.partyIds = ['player', ...(this.partyRoster?.getActiveAllies() ?? [])
      .filter(a => !!this.npcSystem.getNPC(a.npcId))
      .map(a => a.id)]
    this.aiSystem.setPartyFrozen(true)
    this.emitLifecycle('start')

    this.battleToken++
    this.isActive = true
    this.activeNpcId = npcId
    this.phase = 'resolving'
    this.highlightedActionIndex = 0
    this.enemyHP = this.clusterHPs.get(npcId) ?? 0
    this.guarding.clear()
    this.queuedCommands = []
    this.commandOrder = []
    this.commandIndex = 0
    this.autoMenu = null
    this.autoMode = null
    this.planning = false
    this.roundAuto = false
    this.fastForward = false
    this.round = 0
    this.introShown = false
    this.defeatedThisBattle = 0
    this.enemyStatsRevealed = false

    // ── Initiative: average side speed + d6, the side that started the fight gets a bias ──
    const bias = TURN_TUNING.initiativeBias
    const partyInit = rollInitiative(average(this.livingParty().map(id => this.statsOf(id).spd)), trigger === 'player' ? bias : 0)
    const enemyInit = rollInitiative(average(this.clusterNpcIds.map(id => this.statsOf(id).spd)), trigger === 'enemy' ? bias : 0)
    this.initiative = partyInit >= enemyInit ? 'party' : 'enemy'
    this.statusText = this.initiative === 'party'
      ? (trigger === 'enemy' ? `${npc.id} closes in — but you're quicker!` : `You challenge ${npc.id}. First strike!`)
      : (trigger === 'enemy' ? `Ambush! ${npc.id} strikes first.` : `${npc.id} reacts faster — the enemy moves first!`)

    this.dialogueManager?.hideInteractionPrompt()
    this.clearPromptState()
    this.stageClusterBattlePositions()
    this.syncBattleFacing()

    this.syncTargetMarker(false)
    if (this.cameraManager && this.battlePlayerPos && this.battleEnemyPos) {
      console.log(`⚔️ Battle start: npc=${npcId}, trigger=${trigger}, party=${this.partyIds.join(',')}, cluster=${this.clusterNpcIds.length}, initiative=${this.initiative} (${partyInit.toFixed(1)} vs ${enemyInit.toFixed(1)})`)
      this.cameraManager.enterBattleMode(this.battlePlayerPos, this.battleEnemyPos, ['player', this.activeNpcId ?? npcId])
    }

    // The first round starts once the opening cinematic has played (see update()).
    this.roundPending = true
    this.renderBattleOverlay()
    logger.info(LogModule.SYSTEM, `Battle started with NPC "${npcId}" (${trigger}), party ${this.partyIds.length}, cluster ${this.clusterNpcIds.length}`)
    this.soundSystem?.pauseAreaMusic(1)
    this.soundSystem?.startBattleTheme(this.moonPhaseSource?.() ?? 'full')
    return true
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PARTY-VS-PARTY ROUNDS
  //
  //   round = [party side, enemy side]  (reversed when the enemy has initiative)
  //   party side:  command phase — each living member, fastest first, picks an
  //                action + target (L steps back to the previous member) —
  //                then every command executes, fastest first, fully animated.
  //   enemy side:  every living enemy, fastest first, attacks a party member.
  //   end of round: poison ticks / status durations.
  // ══════════════════════════════════════════════════════════════════════════

  private beginRound(): void {
    if (!this.isActive || this.phase === 'ended') return
    this.round++
    if (this.round === 1) this.flashBanner(this.initiative === 'party' ? 'FIRST STRIKE' : 'AMBUSH!')
    this.roundSides = this.initiative === 'party' ? ['party', 'enemy'] : ['enemy', 'party']
    this.sideIndex = 0
    this.nextSide()
  }

  private nextSide(): void {
    if (!this.isActive || this.phase === 'ended') return
    if (this.sideIndex >= this.roundSides.length) {
      this.endRound()
      return
    }
    const side = this.roundSides[this.sideIndex++]
    if (side === 'party') this.beginCommandPhase()
    else void this.runEnemyPhase()
  }

  private endRound(): void {
    const roundText = this.finishRound()
    if (this.checkAllEnemiesDefeated(`${roundText} All enemies defeated!`.trim())) return
    if (this.checkPartyDefeated()) return
    if (roundText) this.statusText = roundText
    this.beginRound()
  }

  /** Living party members, fastest first (ties keep party order). */
  private speedOrder(ids: string[]): string[] {
    return ids.map((id, i) => ({ id, i, spd: this.statsOf(id).spd }))
      .sort((a, b) => b.spd - a.spd || a.i - b.i)
      .map(e => e.id)
  }

  private beginCommandPhase(): void {
    this.commandOrder = this.speedOrder(this.livingParty())
    if (this.commandOrder.length === 0) {
      this.checkPartyDefeated()
      return
    }
    this.commandIndex = 0
    this.queuedCommands = []
    this.phase = 'player-turn'
    this.fastForward = false
    this.skipTapCount = 0
    this.promptMember()
    if (this.autoMode) this.scheduleAuto()
  }

  /** Member whose command is being chosen (null outside the command phase). */
  private currentMemberId(): string | null {
    if (this.phase !== 'player-turn') return null
    return this.commandOrder[this.commandIndex] ?? null
  }

  private actionsFor(id: string): BattleActionDef[] {
    const order = getBattleActionOrder().map(a => BATTLE_ACTION_DEFS[a])
    return id === 'player' ? order : order.filter(d => ALLY_ACTIONS.includes(d.id))
  }

  private commandPrompt(): string {
    const id = this.currentMemberId()
    if (!id) return this.statusText
    return this.partyIds.length > 1 ? `${this.nameOf(id)} — choose a command.` : 'Choose an action.'
  }

  /** Show the action bar for the current member and frame them. */
  private promptMember(): void {
    const id = this.currentMemberId()
    if (!id) return
    const prevAction = this.menuActions[this.highlightedActionIndex]?.id
    this.menuActions = this.actionsFor(id)
    const keep = prevAction ? this.menuActions.findIndex(d => d.id === prevAction) : -1
    this.highlightedActionIndex = keep >= 0 ? keep : 0
    this.exitTargetSelect()
    this.autoMenu = null
    this.battlePlayerPos = this.anchorOf(id)
    if (this.cameraManager?.isInBattleMode() && this.battlePlayerPos && this.battleEnemyPos) {
      this.cameraManager.updateBattlePositions(this.battlePlayerPos, this.battleEnemyPos, this.focusIdsFor(id, this.activeNpcId))
      if (!this.isOpeningCinematicPlaying()) this.cameraManager.battleCutTo('attackerFocus')
    }
    // Round 1 keeps the initiative line until the first command is chosen.
    const keepIntro = this.round === 1 && this.commandIndex === 0 && this.queuedCommands.length === 0 && this.initiative === 'party' && !this.introShown
    this.introShown = true
    this.statusText = keepIntro ? this.statusText : this.commandPrompt()
    this.renderBattleOverlay()
  }

  /** Store the current member's command; move on to the next member or execute. */
  private commitCommand(cmd: BattleCommand): void {
    this.queuedCommands.push(cmd)
    this.soundSystem?.playUISfx('confirm')
    this.exitTargetSelect()
    // Escape ends command entry at once (it resolves at the Player's speed slot).
    if (cmd.kind === 'escape') { void this.executePartyCommands(); return }
    this.commandIndex++
    if (this.commandIndex >= this.commandOrder.length) {
      if (this.planning) {
        // Set-Actions done: this round runs with the plan, and so does every round after
        this.planning = false
        this.autoMode = { kind: 'plan', plan: this.planFromCommands(this.queuedCommands) }
        this.roundAuto = true
        this.flashBanner('🔁 AUTO · Set-Actions')
      }
      void this.executePartyCommands()
    }
    else this.promptMember()
  }

  private async executePartyCommands(): Promise<void> {
    const token = this.battleToken
    this.phase = 'resolving'
    this.exitTargetSelect()
    this.autoMenu = null
    const cmds = this.queuedCommands
    this.queuedCommands = []
    // A round picked by hand becomes the Replay plan (it carries across battles)
    if (!this.roundAuto && cmds.length && !cmds.some(c => c.kind === 'escape' || c.kind === 'talk')) {
      setReplayPlan(this.planFromCommands(cmds))
    }
    this.roundAuto = false
    this.renderBattleOverlay()
    await this.runQueue(cmds, token)
    if (!this.alive(token)) return
    this.nextSide()
  }

  private async runEnemyPhase(): Promise<void> {
    const token = this.battleToken
    this.phase = 'resolving'
    this.renderBattleOverlay()
    const cmds: BattleCommand[] = this.clusterNpcIds.map(id => ({ actorId: id, kind: 'attack' as const }))
    await this.runQueue(cmds, token)
    if (!this.alive(token)) return
    this.nextSide()
  }

  private alive(token: number): boolean {
    return this.isActive && token === this.battleToken && this.phase !== 'ended'
  }

  /** Execute commands fastest-first. Fallen actors are skipped; dead targets are retargeted. */
  private async runQueue(cmds: BattleCommand[], token: number): Promise<void> {
    const order = cmds.map((c, i) => ({ c, i, spd: this.statsOf(c.actorId).spd }))
      .sort((a, b) => b.spd - a.spd || a.i - b.i)
      .map(e => e.c)
    // A missed basic attack costs this side its next actions this round
    let skipLeft = 0
    for (const cmd of order) {
      if (!this.alive(token)) return
      const party = this.isPartyId(cmd.actorId)
      if (party ? this.isDownId(cmd.actorId) : !this.clusterNpcIds.includes(cmd.actorId)) continue
      if (skipLeft > 0) {
        skipLeft--
        if (party) this.guarding.delete(cmd.actorId)
        this.popup(cmd.actorId, '⏭ TURN LOST', '#bbbbbb')
        this.statusText = `${this.nameOf(cmd.actorId)} loses the turn (miss).`
        this.renderBattleOverlay()
        await this.wait(450)
        continue
      }
      if (party) this.guarding.delete(cmd.actorId)
      this.actingId = cmd.actorId
      this.actingTargetId = null
      this.renderBattleOverlay()
      this.lastActionMissed = false
      try {
        await this.performCommand(cmd)
      } catch (err) {
        console.error('⚔️ Battle action failed', cmd, err)
      }
      if (this.lastActionMissed) {
        this.lastActionMissed = false
        const left = order.slice(order.indexOf(cmd) + 1).filter(c =>
          this.isPartyId(c.actorId) ? !this.isDownId(c.actorId) : this.clusterNpcIds.includes(c.actorId)).length
        const penalty = Math.min(TURN_TUNING.missTurnPenalty, left)
        if (penalty > 0) {
          skipLeft += penalty
          this.flashBanner(`MISS — −${penalty} TURN${penalty > 1 ? 'S' : ''}`)
        }
      }
      this.actingId = null
      this.actingTargetId = null
      if (!this.alive(token)) return
      this.renderBattleOverlay()
      if (this.checkAllEnemiesDefeated('All enemies defeated!')) return
      if (this.checkPartyDefeated()) return
    }
    this.fastForward = false
  }

  private async performCommand(cmd: BattleCommand): Promise<void> {
    if (!this.isPartyId(cmd.actorId)) {
      await this.actEnemyAttack(cmd.actorId)
      return
    }
    // Sleep / stun keep a party member from acting.
    const member = this.memberTarget(cmd.actorId)
    if (member && (member.status.has('sleep') || member.status.has('stun') || member.status.has('bind'))) {
      const intent = this.abilitySystem?.resolveEnemyIntent(member)
      if (intent && intent.intent === 'skip') {
        this.statusText = intent.message ?? `${this.nameOf(cmd.actorId)} can't move.`
        this.popup(cmd.actorId, member.status.has('sleep') ? '💤' : '💫', '#c9a9ff')
        this.renderBattleOverlay()
        await this.wait(650)
        return
      }
    }
    switch (cmd.kind) {
      case 'attack': await this.actAttack(cmd.actorId, this.resolveEnemyTarget(cmd.targetId)); return
      case 'ability': await this.actAbility(cmd.actorId, cmd.ref ?? '', cmd.targetId); return
      case 'item': await this.actItem(cmd.actorId, cmd.ref ?? '', cmd.targetId ?? cmd.actorId); return
      case 'guard': await this.actGuard(cmd.actorId); return
      case 'talk': await this.actTalk(this.resolveEnemyTarget(cmd.targetId)); return
      case 'escape': await this.actEscape(); return
    }
  }

  /** A queued enemy target that has fallen is replaced by the focused / first living enemy. */
  private resolveEnemyTarget(id: string | undefined): string | null {
    if (id && this.clusterNpcIds.includes(id)) return id
    if (this.activeNpcId && this.clusterNpcIds.includes(this.activeNpcId)) return this.activeNpcId
    return this.clusterNpcIds[0] ?? null
  }

  // ── Combatant helpers ────────────────────────────────────────────────────

  private isPartyId(id: string): boolean {
    return id === 'player' || (ALLY_IDS as readonly string[]).includes(id)
  }

  private allyDef(id: string): AllyDefinition | null {
    return (ALLY_IDS as readonly string[]).includes(id) ? ALLY_DEFS[id as AllyId] : null
  }

  /** Animation / NPC id ('player', an ally's NPC id, or the enemy's NPC id). */
  private animIdOf(id: string): string {
    return this.allyDef(id)?.npcId ?? id
  }

  private nameOf(id: string): string {
    if (id === 'player') return 'You'
    return this.allyDef(id)?.name ?? id
  }

  private colorOf(id: string): string {
    if (id === 'player') return PLAYER_COLOR
    return this.allyDef(id)?.color ?? '#ff6b6b'
  }

  private enemyStatsFor(id: string): CombatStats {
    const cls = this.npcSystem.getNPC(id)?.npcClass ?? 'red'
    return ENEMY_STATS[cls] ?? ENEMY_STATS.red
  }

  private statsOf(id: string): { atk: number; def: number; spd: number } {
    if (id === 'player') {
      const weapon = this.itemSystem?.getEquipped('Weapon')?.data.statMods.attack ?? 0
      return { atk: PLAYER_COMBAT.atk + weapon, def: PLAYER_COMBAT.def, spd: PLAYER_COMBAT.spd }
    }
    const ally = this.allyDef(id)
    if (ally) return ally.stats
    return this.enemyStatsFor(id)
  }

  /** Staged battle position (player: capsule centre; NPCs: feet). */
  private homeOf(id: string): THREE.Vector3 | null {
    return (this.isPartyId(id) ? this.partyPositions.get(id) : this.clusterPositions.get(id)) ?? null
  }

  /** Feet position (for ground markers / VFX). */
  private feetOf(id: string): THREE.Vector3 | null {
    const p = this.homeOf(id)
    if (!p) return null
    return id === 'player' ? p.clone().add(new THREE.Vector3(0, -PLAYER_HALF_HEIGHT, 0)) : p.clone()
  }

  /** Battle-camera 'player' anchor for a party member (matches the player's capsule centre). */
  private anchorOf(id: string, at?: THREE.Vector3): THREE.Vector3 | null {
    const p = at ?? this.homeOf(id)
    if (!p) return null
    return id === 'player' || !this.isPartyId(id) ? p.clone() : p.clone().add(new THREE.Vector3(0, PLAYER_HALF_HEIGHT, 0))
  }

  private chestOf(id: string): THREE.Vector3 | null {
    const feet = this.feetOf(id)
    return feet ? feet.add(new THREE.Vector3(0, 1.0, 0)) : null
  }

  private setActorPos(id: string, pos: THREE.Vector3): void {
    if (id === 'player') { this.playerController?.setPosition(pos); return }
    const npc = this.npcSystem.getNPC(this.animIdOf(id))
    if (!npc) return
    npc.position.copy(pos)
    npc.model.position.copy(pos)
  }

  private anim(id: string, clip: string, fade = 0.12): void {
    try { this.charAnimSystem.crossfadeTo(this.animIdOf(id), clip, fade) } catch (_) { /* clip missing */ }
  }

  private memberTarget(id: string): PartyMember | null {
    return this.abilitySystem?.getPartyMember(id) ?? null
  }

  private hpOf(id: string): number {
    if (!this.isPartyId(id)) return this.clusterHPs.get(id) ?? 0
    if (id === 'player') return this.playerHP
    return this.partyRoster?.getHP(id as AllyId) ?? 0
  }

  private maxHpOf(id: string): number {
    if (!this.isPartyId(id)) return this.enemyMaxHP.get(id) ?? this.enemyStatsFor(id).maxHP
    if (id === 'player') return this.maxPlayerHP
    return this.allyDef(id)?.stats.maxHP ?? 1
  }

  private hpRatio(id: string): number {
    return this.hpOf(id) / Math.max(1, this.maxHpOf(id))
  }

  private isDownId(id: string): boolean {
    if (!this.isPartyId(id)) return !this.clusterHPs.has(id)
    return this.hpOf(id) <= 0
  }

  private livingParty(): string[] {
    return this.partyIds.filter(id => !this.isDownId(id))
  }

  private setPartyHP(id: string, hp: number): void {
    const wasDown = this.isDownId(id)
    const before = this.hpOf(id)
    const clamped = Math.max(0, Math.min(this.maxHpOf(id), Math.round(hp)))
    // Controller rumble when the party is hurt in battle (stronger for the Player)
    if (this.isActive && clamped < before) {
      const share = Math.min(1, ((before - clamped) / Math.max(1, this.maxHpOf(id))) * 3)
      const strength = (0.35 + 0.65 * share) * (id === 'player' ? 1 : 0.6)
      rumble(strength, clamped <= 0 ? 400 : 140 + 120 * share)
    }
    if (id === 'player') this.playerHP = clamped
    else this.partyRoster?.setHP(id as AllyId, clamped)
    const down = clamped <= 0
    if (down && !wasDown) {
      this.anim(id, 'death', 0.2)
      this.guarding.delete(id)
      this.popup(id, 'KO', '#ff6b6b')
    } else if (!down && wasDown) {
      this.anim(id, 'idle', 0.3)
      this.popup(id, 'REVIVED', '#7dffb0')
    }
    this.renderPartyPanel()
  }

  /**
   * Keep the AbilitySystem party in sync with the roster: the Player (added by
   * AbilityRuntime) plus each travelling ally, with its own HP / EP / statuses.
   */
  /** Register following allies with the AbilitySystem (own HP/EP pools). Also used by the field leader swap. */
  public syncPartyMembers(): void {
    const a = this.abilitySystem
    const roster = this.partyRoster
    if (!a || !roster) return
    for (const def of Object.values(ALLY_DEFS)) {
      if (!roster.isFollowing(def.id)) { a.removePartyMember(def.id); continue }
      let status = this.allyStatus.get(def.id)
      if (!status) { status = new CombatantStatus(); this.allyStatus.set(def.id, status) }
      const id = def.id
      a.addPartyMember({
        id, name: def.name, side: 'ally', element: 'neutral', status,
        getHP: () => roster.getHP(id),
        getMaxHP: () => def.stats.maxHP,
        isDown: () => roster.getHP(id) <= 0,
        setHP: v => this.setPartyHP(id, v),
        getEP: () => Math.floor(roster.getEP(id)),
        getMaxEP: () => def.stats.maxEP,
        setEP: v => { roster.setEP(id, v); this.renderPartyPanel() },
      })
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise(resolve => window.setTimeout(resolve, this.fastForward ? 0 : ms))
  }

  /** Play a camera shot list and resolve when its last shot completes. */
  private playShots(shots: BattleCameraShot[]): Promise<void> {
    return new Promise(resolve => {
      if (!shots.length) { resolve(); return }
      if (!this.cameraManager?.isInBattleMode()) {
        for (const s of shots) { s.onStart?.(); s.onComplete?.() }
        resolve()
        return
      }
      const last = shots[shots.length - 1]
      const done = last.onComplete
      last.onComplete = () => { done?.(); resolve() }
      this.attackSequencePlaying = true
      this.cameraManager.battlePlaySequence(shots)
      if (this.fastForward) this.cameraManager.getBattleCameraController().skipSequence()
    })
  }

  /** Point the camera pair at a party actor (or the party member an enemy attacks) and an enemy. */
  private frame(partyId: string, enemyId: string, partyPos?: THREE.Vector3): void {
    const p = this.anchorOf(partyId, partyPos)
    const e = this.homeOf(enemyId)
    if (p && e) this.cameraManager?.updateBattlePositions(p, e, this.focusIdsFor(partyId, enemyId))
  }

  /** Actor ids at the battle camera's two anchors (shot subjects: never hidden, never blockers). */
  private focusIdsFor(partyId: string, enemyId: string | null): string[] {
    return enemyId ? [this.animIdOf(partyId), enemyId] : [this.animIdOf(partyId)]
  }

  // ── Party actions ────────────────────────────────────────────────────────

  private actorUsesRanged(id: string): boolean {
    if (id === 'player') return this.itemSystem?.getEquipped('Weapon')?.data.range === 'ranged'
    return this.allyDef(id)?.weaponStyle === 'ranged'
  }

  /** Basic attack — hit roll by speed (misses still swing), damage by ATK / DEF. */
  private async actAttack(actorId: string, targetId: string | null): Promise<void> {
    if (!targetId) return
    this.actingTargetId = targetId
    const outcome = this.rollPartyAttack(actorId, targetId)
    const apply = (): boolean => {
      if (!outcome.hit) {
        this.lastActionMissed = true
        this.popup(targetId, 'MISS', '#e6e6e6')
        this.dodge(targetId, actorId)
        this.statusText = `${this.nameOf(actorId)} ${actorId === 'player' ? 'miss' : 'misses'} ${targetId}!`
        this.renderBattleOverlay()
        return false
      }
      this.popupDamage(targetId, outcome.damage)
      const defeated = this.applyEnemyDamage(targetId, outcome.damage)
      if (!defeated) this.anim(targetId, 'hit', 0.08)
      this.statusText = `${this.nameOf(actorId)} ${actorId === 'player' ? 'hit' : 'hits'} ${targetId} for ${outcome.damage}.${defeated ? ` ${targetId} is defeated.` : ''}`
      this.renderBattleOverlay()
      return defeated
    }
    if (this.actorUsesRanged(actorId) && this.castPresenter) {
      await this.actRangedShot(actorId, targetId, apply)
      return
    }
    const clip = actorId === 'player'
      ? (this.itemSystem?.getEquipped('Weapon') ? 'sword_attack' : 'attack')
      : actorId === 'ember' ? 'attack_cross' : 'attack'
    await this.actMeleeStrike(actorId, targetId, clip, apply)
  }

  /**
   * When a strike connects: a share of the attack clip's length (the swing
   * reaches the target about halfway through), 0 when fast-forwarding.
   */
  private impactDelay(actorId: string, clip: string): number {
    if (this.fastForward) return 0
    const dur = this.charAnimSystem.getAction(this.animIdOf(actorId), clip)?.getClip().duration ?? 0.8
    return Math.max(0.18, Math.min(0.45, dur * 0.45))
  }

  private rollPartyAttack(actorId: string, targetId: string): { hit: boolean; damage: number } {
    const a = this.abilitySystem
    const member = this.memberTarget(actorId)
    const s = this.statsOf(actorId)
    const t = this.statsOf(targetId)
    if (member?.status.has('delude') && Math.random() < 0.4) return { hit: false, damage: 0 }
    if (Math.random() > hitChance(s.spd, t.spd)) return { hit: false, damage: 0 }
    const raw = rollBasicDamage(s.atk, t.def)
    if (!a || !member) return { hit: true, damage: raw }
    const enemy = this.getEnemyTarget(targetId)
    const dmg = a.scaleOutgoingDamage(raw, member, enemy)
    if (enemy.status.has('sleep') && Math.random() < 0.5) enemy.status.remove('sleep')
    return { hit: true, damage: dmg }
  }

  /** Dash to the target, strike (apply on impact), hold on a kill, return home. */
  private async actMeleeStrike(actorId: string, targetId: string, clip: string, apply: () => boolean): Promise<void> {
    const home = this.homeOf(actorId)
    const enemyPos = this.homeOf(targetId)
    if (!home || !enemyPos || !this.cameraManager?.isInBattleMode()) { apply(); return }
    const fwd = enemyPos.clone().sub(home)
    fwd.y = 0
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1)
    fwd.normalize()
    const strikePos = enemyPos.clone().addScaledVector(fwd, -this.strikeRange)
    strikePos.y = home.y
    let defeated = false
    let applied = false
    const applyOnce = (): void => { if (applied) return; applied = true; defeated = apply() }
    const impact = this.impactDelay(actorId, clip)
    await this.playShots([{
      type: 'strikeImpact',
      duration: Math.max(0.55, impact + 0.3),
      onStart: () => {
        this.setActorPos(actorId, strikePos)
        this.frame(actorId, targetId, strikePos)
        this.anim(actorId, clip, 0.08)
        // Numbers, hit reaction and rumble land exactly when the swing connects
        window.setTimeout(() => { if (this.isActive) applyOnce() }, impact * 1000)
      },
      onComplete: applyOnce,
    }])
    if (defeated) await this.playShots([{ type: 'deathHold', duration: this.deathHoldSeconds }])
    await this.playShots([{
      type: 'attackerFocus',
      duration: 0.3,
      onStart: () => {
        this.setActorPos(actorId, home)
        this.frame(actorId, this.resolveEnemyTarget(targetId) ?? targetId, home)
        this.anim(actorId, 'idle', 0.15)
        if (!defeated && this.clusterHPs.has(targetId)) this.anim(targetId, 'idle', 0.2)
      },
    }])
  }

  /** Ranged ATK: aim + shoot in place, tracer to the target, apply on contact. */
  private actRangedShot(actorId: string, targetId: string, apply: () => boolean): Promise<void> {
    const home = this.feetOf(actorId)
    const target = this.chestOf(targetId)
    if (!this.castPresenter || !home || !target) { apply(); return Promise.resolve() }
    this.frame(actorId, targetId)
    this.cameraManager?.battleCutTo('attackerFocus')
    return new Promise(resolve => {
      this.castPresenter!.presentShot({
        casterId: this.animIdOf(actorId),
        casterPos: actorId === 'player' ? this.homeOf('player')!.clone() : home,
        facing: this.facingFrom(actorId, targetId),
        target,
        onImpact: () => {
          this.cameraManager?.battleCutTo('targetReaction')
          apply()
        },
        onDone: () => {
          if (this.clusterHPs.has(targetId)) this.anim(targetId, 'idle', 0.15)
          resolve()
        },
      })
      if (this.fastForward) this.castPresenter!.skip()
    })
  }

  private facingFrom(fromId: string, toId: string): THREE.Vector3 {
    const a = this.homeOf(fromId)
    const b = this.homeOf(toId)
    if (!a || !b) return new THREE.Vector3(0, 0, 1)
    const f = b.clone().sub(a)
    f.y = 0
    return f.lengthSq() > 1e-6 ? f.normalize() : new THREE.Vector3(0, 0, 1)
  }

  /** Abilities: physical ones dash in like ATK, everything else is cast in place. */
  private async actAbility(actorId: string, abilityId: string, targetId: string | undefined): Promise<void> {
    const a = this.abilitySystem
    const def = a?.getDefinition(abilityId)
    if (!a || !def?.battle) return
    const blocked = a.checkUsable(abilityId, 'battle', actorId)
    if (blocked) {
      this.statusText = `${this.nameOf(actorId)}: ${def.icon} ${def.name} — ${blocked}`
      this.popup(actorId, '✕', '#bbbbbb')
      this.renderBattleOverlay()
      await this.wait(650)
      return
    }
    const mode = def.battle.target
    const enemyTarget = mode === 'enemy' ? this.resolveEnemyTarget(targetId) : null
    const allyTarget = (mode === 'ally' || mode === 'fallen-ally') ? targetId : undefined
    if (enemyTarget) this.actingTargetId = enemyTarget
    const resolve = (): void => {
      const before = new Map(this.clusterNpcIds.map(id => [id, this.clusterHPs.get(id) ?? 0] as const))
      const partyBefore = new Map(this.partyIds.map(id => [id, this.hpOf(id)] as const))
      const result = a.castInBattle(abilityId, this.buildAbilityContext(enemyTarget ?? undefined, allyTarget), actorId)
      for (const [id, hp] of before) {
        const after = this.clusterHPs.get(id) ?? 0
        if (after < hp) this.popupDamage(id, hp - after)
      }
      for (const [id, hp] of partyBefore) {
        const after = this.hpOf(id)
        if (after > hp && hp > 0) this.popupHeal(id, after - hp)
        else if (after < hp) this.popupDamage(id, hp - after)
      }
      this.statusText = result.messages.join(' ')
      this.renderBattleOverlay()
    }

    const focus = enemyTarget ?? this.resolveEnemyTarget(undefined)
    if (isPhysicalAbility(def) && enemyTarget) {
      this.statusText = `${this.nameOf(actorId)}: ${def.icon} ${def.name}!`
      this.renderBattleOverlay()
      await this.actMeleeStrike(actorId, enemyTarget, 'attack_cross', () => {
        resolve()
        return !this.clusterNpcIds.includes(enemyTarget)
      })
      return
    }
    const casterPos = actorId === 'player' ? this.homeOf('player') : this.feetOf(actorId)
    if (!this.castPresenter || !casterPos || !this.cameraManager?.isInBattleMode()) {
      resolve()
      return
    }

    // Spell: cast in place.
    this.statusText = `${this.nameOf(actorId)}: ${def.icon} ${def.name}!`
    this.renderBattleOverlay()
    const offensive = mode === 'enemy' || mode === 'all-enemies'
    const targets: THREE.Vector3[] = []
    if (mode === 'enemy' && enemyTarget) targets.push(this.chestOf(enemyTarget)!)
    else if (mode === 'all-enemies') for (const id of this.clusterNpcIds) { const c = this.chestOf(id); if (c) targets.push(c) }
    else if ((mode === 'ally' || mode === 'fallen-ally') && allyTarget && allyTarget !== actorId) { const c = this.chestOf(allyTarget); if (c) targets.push(c) }
    else if (mode === 'all-allies') for (const id of this.livingParty()) { if (id !== actorId) { const c = this.chestOf(id); if (c) targets.push(c) } }
    if (focus) this.frame(actorId, focus)
    this.cameraManager.battleCutTo('attackerFocus')
    await new Promise<void>(done => {
      this.castPresenter!.presentSpell({
        casterId: this.animIdOf(actorId),
        def,
        loop: 'battle',
        casterPos: casterPos.clone(),
        casterGroundY: this.feetOf(actorId)?.y,
        facing: focus ? this.facingFrom(actorId, focus) : undefined,
        targets,
        onRelease: () => {
          if (offensive) this.cameraManager?.getBattleCameraController().tweenTo('wideAction', 0.3)
        },
        onImpact: () => {
          if (mode === 'enemy') this.cameraManager?.battleCutTo('targetReaction')
          resolve()
          if (offensive) for (const nid of this.clusterNpcIds) this.anim(nid, 'hit', 0.08)
        },
        onDone: () => {
          for (const nid of this.clusterNpcIds) this.anim(nid, 'idle', 0.15)
          done()
        },
      })
      if (this.fastForward) this.castPresenter!.skip()
    })
  }

  /** Items: interact clip in place; the effect goes to the chosen party member. */
  private async actItem(actorId: string, itemId: string, targetId: string): Promise<void> {
    const def = this.itemSystem?.getDefinition(itemId)
    const apply = (): void => {
      const text = this.applyItemTo(itemId, targetId)
      this.statusText = `${this.nameOf(actorId)}: ${text}`
      this.renderBattleOverlay()
    }
    const casterPos = actorId === 'player' ? this.homeOf('player') : this.feetOf(actorId)
    if (!this.castPresenter || !casterPos) { apply(); return }
    const focus = this.resolveEnemyTarget(undefined)
    if (focus) this.frame(actorId, focus)
    this.cameraManager?.battleCutTo('attackerFocus')
    this.statusText = `${this.nameOf(actorId)}: ${def ? `${def.icon} ${def.name}` : 'Item'}`
    this.renderBattleOverlay()
    await new Promise<void>(done => {
      this.castPresenter!.presentItemUse({
        casterId: this.animIdOf(actorId),
        casterPos: (targetId !== actorId ? this.feetOf(targetId) ?? casterPos : casterPos).clone(),
        onUse: apply,
        onDone: () => done(),
      })
      if (this.fastForward) this.castPresenter!.skip()
    })
  }

  /** Consume `itemId` and apply it to one party member. Returns narration. */
  private applyItemTo(itemId: string, targetId: string): string {
    const items = this.itemSystem
    const def = items?.getDefinition(itemId)
    if (!items || !def) return "Can't use that."
    if (!items.hasItem(itemId)) return `No ${def.name} left!`
    const down = this.isDownId(targetId)
    if (down && itemId !== REVIVE_ITEM) return `${this.nameOf(targetId)} has fallen — ${def.name} has no effect.`
    const effects = items.useItem(itemId, 'battle')
    if (!effects) return `Can't use ${def.name} right now.`
    const member = this.memberTarget(targetId)
    const before = this.hpOf(targetId)
    for (const fx of effects) {
      if (fx.stat === 'hp') this.setPartyHP(targetId, this.hpOf(targetId) + fx.value)
      else if (fx.stat === 'hpPercent') this.setPartyHP(targetId, this.hpOf(targetId) + Math.round(this.maxHpOf(targetId) * fx.value / 100))
      else if ((fx.stat === 'mp' || fx.stat === 'ep') && this.abilitySystem && member) {
        if (member.setEP) member.setEP(this.abilitySystem.getMemberEP(member) + fx.value)
        else this.abilitySystem.restoreEP(fx.value)
      } else if (fx.stat.startsWith('cure:') && member) {
        const which = fx.stat.slice(5)
        member.status.cure(which === 'all' ? 'all-negative' : [which as never])
      }
    }
    const gained = this.hpOf(targetId) - before
    if (gained > 0 && !down) this.popupHeal(targetId, gained)
    this.renderPartyPanel()
    return `${def.icon} ${def.name} on ${targetId === 'player' ? 'yourself' : this.nameOf(targetId)}${gained > 0 ? ` (+${gained} HP)` : ''}.`
  }

  private async actGuard(actorId: string): Promise<void> {
    this.guarding.add(actorId)
    // Bracing lets the player size up the opponent — reveals enemy stats for the rest of the battle.
    if (actorId === 'player') this.enemyStatsRevealed = true
    this.popup(actorId, '🛡 GUARD', '#7CFC98')
    this.statusText = `${this.nameOf(actorId)} ${actorId === 'player' ? 'brace' : 'braces'} for the next attack.`
    this.renderBattleOverlay()
    await this.wait(450)
  }

  /** Attempt to talk the enemy down — a chance to end the battle peacefully. */
  private async actTalk(targetId: string | null): Promise<void> {
    const npc = targetId ? this.npcSystem.getNPC(targetId) : null
    if (!npc) return
    this.actingTargetId = npc.id
    this.anim('player', 'talking', 0.2)
    await this.wait(500)
    this.anim('player', 'idle', 0.2)
    if (Math.random() < 0.3) {
      this.aiSystem.disengageFromPlayer(npc.id)
      this.phase = 'ended'
      this.statusText = `${npc.id} backs down. The fight is over.`
      this.renderBattleOverlay()
      return
    }
    this.popup(npc.id, '…', '#c9a9ff')
    this.statusText = `${npc.id} isn't convinced.`
    this.renderBattleOverlay()
    await this.wait(350)
  }

  /** Escape: 50 % + 5 % per point of party-over-enemy average speed (50–100 %). */
  private async actEscape(): Promise<void> {
    const t = TURN_TUNING
    const diff = average(this.livingParty().map(id => this.statsOf(id).spd)) - average(this.clusterNpcIds.map(id => this.statsOf(id).spd))
    const chance = Math.max(t.escapeBase, Math.min(1, t.escapeBase + diff * t.escapePerSpd))
    if (Math.random() < chance) {
      this.statusText = 'You escaped the battle.'
      this.renderBattleOverlay()
      this.leaveBattle(true)
      return
    }
    this.popup('player', "Can't escape!", '#ffd866')
    this.statusText = "Couldn't get away!"
    this.renderBattleOverlay()
    await this.wait(600)
  }

  // ── Enemy actions ────────────────────────────────────────────────────────

  /** Weighted pick: wounded party members draw more attacks. */
  private pickEnemyTarget(): string | null {
    const living = this.livingParty()
    if (!living.length) return null
    const weights = living.map(id => 1 + (1 - this.hpRatio(id)) * 1.5)
    let r = Math.random() * weights.reduce((x, y) => x + y, 0)
    for (let i = 0; i < living.length; i++) {
      r -= weights[i]
      if (r <= 0) return living[i]
    }
    return living[living.length - 1]
  }

  /**
   * Resolves the acting enemy's statuses, hit roll (speed) and damage against
   * one party member. Guard halves the hit.
   */
  private planEnemyAction(npcId: string, targetId: string): { acts: boolean; hit: boolean; damage: number; notes: string[] } {
    const a = this.abilitySystem
    const member = this.memberTarget(targetId)
    const s = this.statsOf(npcId)
    const t = this.statsOf(targetId)
    const guard = (d: number) => (this.guarding.has(targetId) ? Math.max(1, Math.floor(d * 0.5)) : d)
    const base = rollBasicDamage(s.atk, t.def)
    const speedHit = Math.random() < hitChance(s.spd, t.spd)
    if (!a || !member) return { acts: true, hit: speedHit, damage: guard(base), notes: [] }

    const enemy = this.getEnemyTarget(npcId)
    const intent = a.resolveEnemyIntent(enemy)
    const notes = intent.message ? [intent.message] : []
    if (intent.intent === 'skip') return { acts: false, hit: false, damage: 0, notes }
    if (intent.intent === 'self-hit') {
      const self = Math.max(1, Math.round(base * 0.6))
      this.popupDamage(npcId, self)
      this.applyEnemyDamage(npcId, self)
      notes.push(`(${self} damage)`)
      return { acts: false, hit: false, damage: 0, notes }
    }
    if (intent.intent === 'miss' || !speedHit) return { acts: true, hit: false, damage: 0, notes }
    const damage = guard(a.scaleIncomingDamage(base, enemy, member))
    const afflicted = a.rollEnemyAffliction(member)
    if (afflicted) notes.push(afflicted)
    return { acts: true, hit: true, damage, notes }
  }

  /** Enemy turn: hold on the attacker, dash to its target, strike (or miss), return. */
  private async actEnemyAttack(npcId: string): Promise<void> {
    const npc = this.npcSystem.getNPC(npcId)
    const targetId = this.pickEnemyTarget()
    if (!npc || !targetId) return
    this.actingTargetId = targetId
    const plan = this.planEnemyAction(npcId, targetId)
    const notes = plan.notes.join(' ')

    if (!plan.acts) {
      this.statusText = notes || `${npcId} can't move.`
      this.renderBattleOverlay()
      await this.wait(650)
      return
    }

    let applied = false
    const apply = () => {
      if (applied) return
      applied = true
      if (plan.hit) {
        this.popupDamage(targetId, plan.damage)
        this.setPartyHP(targetId, this.hpOf(targetId) - plan.damage)
        if (!this.isDownId(targetId)) this.anim(targetId, 'hit', 0.08)
        this.statusText = `${npcId} hits ${targetId === 'player' ? 'you' : this.nameOf(targetId)} for ${plan.damage}. ${notes}`.trim()
      } else {
        this.lastActionMissed = true
        this.popup(targetId, 'MISS', '#e6e6e6')
        this.dodge(targetId, npcId)
        this.statusText = `${npcId} attacks ${targetId === 'player' ? 'you' : this.nameOf(targetId)} — and misses! ${notes}`.trim()
      }
      this.renderBattleOverlay()
    }

    const enemyHome = this.homeOf(npcId)
    const targetHome = this.homeOf(targetId)
    if (!enemyHome || !targetHome || !this.cameraManager?.isInBattleMode()) { apply(); return }

    const fwd = targetHome.clone().sub(enemyHome)
    fwd.y = 0
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1)
    fwd.normalize()
    const strikePos = targetHome.clone().addScaledVector(fwd, -this.strikeRange)
    strikePos.y = enemyHome.y
    this.frame(targetId, npcId)

    await this.playShots([
      {
        type: 'enemyFocus',
        duration: 0.6,
        onStart: () => {
          this.statusText = `${npcId} attacks ${targetId === 'player' ? 'you' : this.nameOf(targetId)}!`
          this.renderBattleOverlay()
        },
      },
      {
        type: 'playerReaction',
        duration: Math.max(0.6, this.impactDelay(npcId, 'attack') + 0.3),
        onStart: () => {
          this.setActorPos(npcId, strikePos)
          this.anim(npcId, 'attack', 0.1)
          // The hit (number, reaction, rumble) lands when the swing connects
          const impact = this.impactDelay(npcId, 'attack')
          window.setTimeout(() => { if (this.isActive) apply() }, impact * 1000)
        },
        onComplete: () => {
          apply()
          this.setActorPos(npcId, enemyHome)
          this.anim(npcId, 'idle', 0.15)
          if (!this.isDownId(targetId)) window.setTimeout(() => { if (this.isActive && !this.isDownId(targetId)) this.anim(targetId, 'idle', 0.2) }, 350)
        },
      },
    ])
  }

  /**
   * A dodged attack: a quick sidestep away from the attacker's line with a
   * lean and a little hop (0.12 s out, 0.15 s hold, 0.22 s back), while MISS shows.
   */
  private dodge(id: string, attackerId?: string): void {
    const home = this.homeOf(id)?.clone()
    const from = (attackerId ? this.homeOf(attackerId) : null) ?? (this.isPartyId(id) ? this.battleEnemyPos : this.battlePlayerPos)
    if (!home || !from) return
    const f = from.clone().sub(home)
    f.y = 0
    if (f.lengthSq() < 1e-6) return
    f.normalize()
    const sign = Math.random() < 0.5 ? -1 : 1
    const side = new THREE.Vector3(-f.z, 0, f.x).multiplyScalar(0.9 * sign)
    const model = id === 'player' ? this.playerController?.getMesh() ?? null : this.npcSystem.getNPC(this.animIdOf(id))?.model ?? null
    const baseRollZ = model?.rotation.z ?? 0
    const token = (this.dodgeTokens.get(id) ?? 0) + 1
    this.dodgeTokens.set(id, token)
    const OUT = 0.12, HOLD = 0.15, BACK = 0.22
    const start = performance.now()
    const pos = new THREE.Vector3()
    const step = (): void => {
      if (!this.isActive || this.dodgeTokens.get(id) !== token) {
        if (model) model.rotation.z = baseRollZ
        return
      }
      const t = (performance.now() - start) / 1000
      let k: number
      if (t < OUT) { const u = t / OUT; k = 1 - (1 - u) * (1 - u) }                 // ease-out
      else if (t < OUT + HOLD) k = 1
      else if (t < OUT + HOLD + BACK) { const u = (t - OUT - HOLD) / BACK; k = 1 - u * u * (3 - 2 * u) } // smooth back
      else k = 0
      const hop = t < OUT + HOLD ? Math.sin(Math.min(1, t / (OUT + HOLD)) * Math.PI) * 0.12 : 0
      pos.copy(home).addScaledVector(side, k)
      pos.y += hop
      this.setActorPos(id, pos)
      if (model) model.rotation.z = baseRollZ - 0.25 * sign * k
      if (t < OUT + HOLD + BACK) requestAnimationFrame(step)
      else {
        this.setActorPos(id, home)
        if (model) model.rotation.z = baseRollZ
      }
    }
    requestAnimationFrame(step)
  }

  // ── Auto menu: Replay · Auto-Act · Set-Actions · Macros ─────────────────

  /** J / gamepad X: open the Auto menu (or pick its highlighted entry when open). */
  public handleMacroInput(source: InputTraceSource = 'system'): boolean {
    if (!this.isActive) return false
    if (this.phase !== 'player-turn' || this.inventoryDisplay?.isInventoryActive()) return true
    traceInputCommand({ source, target: 'battle', command: 'auto-menu', result: 'executed' })
    if (this.autoMenu) {
      this.pickAutoMenu(this.autoMenu === 'root' ? this.autoMenuCursor : this.macroCursor, source)
      return true
    }
    this.openAutoMenu()
    return true
  }

  /** True while an Auto mode repeats every round. */
  public isAutoActive(): boolean {
    return this.autoMode !== null
  }

  private openAutoMenu(): void {
    if (this.phase !== 'player-turn') return
    this.exitTargetSelect()
    this.autoMenu = 'root'
    this.autoMenuCursor = Math.min(this.autoMenuCursor, AUTO_MENU.length - 1)
    this.soundSystem?.playUISfx('menuOpen')
    this.statusText = 'Auto — choose how the party fights.'
    this.renderBattleOverlay()
  }

  private pickAutoMenu(index: number, source: InputTraceSource): void {
    if (this.autoMenu === 'macros') {
      if (index >= MAX_MACROS) { this.handleBackInput(source); return }
      setLastUsedMacro(index)
      this.startAuto({ kind: 'macro', index })
      return
    }
    const item = AUTO_MENU[index]
    if (!item) { this.handleBackInput(source); return }
    switch (item) {
      case 'replay':
        if (!getReplayPlan()) {
          this.flashBanner('Nothing to replay yet — Auto-Act instead')
          this.startAuto({ kind: 'auto-act' })
        } else {
          this.startAuto({ kind: 'replay' })
        }
        return
      case 'auto-act':
        this.startAuto({ kind: 'auto-act' })
        return
      case 'set-actions':
        // Re-enter command entry from the first member; the last pick starts the loop
        this.autoMenu = null
        this.planning = true
        this.commandIndex = 0
        this.queuedCommands = []
        this.soundSystem?.playUISfx('confirm')
        this.flashBanner('Set-Actions — pick every member\'s command')
        this.promptMember()
        return
      case 'macros':
        this.autoMenu = 'macros'
        this.macroCursor = getLastUsedMacro()
        this.soundSystem?.playUISfx('menuOpen')
        this.statusText = 'Run a macro every round.'
        this.renderBattleOverlay()
        return
    }
  }

  private autoLabel(mode: AutoMode): string {
    switch (mode.kind) {
      case 'replay': return 'Replay'
      case 'auto-act': return 'Auto-Act'
      case 'plan': return 'Set-Actions'
      case 'macro': return getMacro(mode.index).name
    }
  }

  /** Start repeating `mode`; this round runs at once (commands already chosen are kept). */
  private startAuto(mode: AutoMode): void {
    this.autoMode = mode
    this.autoMenu = null
    this.planning = false
    this.soundSystem?.playUISfx('confirm')
    this.flashBanner(`🔁 AUTO · ${this.autoLabel(mode)}`)
    this.runAutoRound()
  }

  /** L / B / right click while looping: back to manual commands (a resolving round still finishes). */
  private stopAuto(): void {
    this.autoMode = null
    if (this.autoTimer !== null) { window.clearTimeout(this.autoTimer); this.autoTimer = null }
    this.soundSystem?.playUISfx('menuClose')
    this.flashBanner('AUTO off')
    if (this.phase === 'player-turn') this.promptMember()
    else this.renderBattleOverlay()
  }

  private scheduleAuto(): void {
    if (this.autoTimer !== null) window.clearTimeout(this.autoTimer)
    const token = this.battleToken
    this.autoTimer = window.setTimeout(() => {
      this.autoTimer = null
      if (!this.autoMode || token !== this.battleToken || this.phase !== 'player-turn') return
      if (this.inventoryDisplay?.isInventoryActive()) return
      this.runAutoRound()
    }, 500)
  }

  /** Fill every remaining member's command from the Auto mode, then execute. */
  private runAutoRound(): void {
    const mode = this.autoMode
    if (!mode || this.phase !== 'player-turn') return
    const replay = mode.kind === 'replay' ? getReplayPlan() : null
    for (let i = this.commandIndex; i < this.commandOrder.length; i++) {
      const id = this.commandOrder[i]
      this.queuedCommands.push(this.autoCommandFor(id, mode, replay))
    }
    this.commandIndex = this.commandOrder.length
    this.autoMenu = null
    this.roundAuto = true
    void this.executePartyCommands()
  }

  private autoCommandFor(id: string, mode: AutoMode, replay: PartyPlan | null): BattleCommand {
    const member = id as MemberId
    switch (mode.kind) {
      case 'macro': return this.commandFromMacro(id, getMacro(mode.index).entries[member] ?? DEFAULT_ENTRY)
      case 'plan': return this.commandFromPlan(id, mode.plan[member])
      case 'replay': return replay?.[member] ? this.commandFromPlan(id, replay[member]) : this.autoActCommand(id)
      case 'auto-act': return this.autoActCommand(id)
    }
  }

  /** A plan entry, honouring an exact ally target when that ally can still take it. */
  private commandFromPlan(actorId: string, entry: PlanEntry | undefined): BattleCommand {
    if (!entry) return this.commandFromMacro(actorId, DEFAULT_ENTRY)
    const cmd = this.commandFromMacro(actorId, entry)
    const want = entry.targetMember
    if (want && cmd.targetId && cmd.kind !== 'attack' && this.partyIds.includes(want) && !this.isDownId(want)) {
      cmd.targetId = want
    }
    return cmd
  }

  /** Concrete commands → a rule-based plan that still makes sense next round / next battle. */
  private planFromCommands(cmds: BattleCommand[]): PartyPlan {
    const plan: PartyPlan = {}
    for (const c of cmds) {
      if (c.kind === 'escape' || c.kind === 'talk') continue
      const entry: PlanEntry = { kind: c.kind, target: 'focus' }
      if (c.ref) entry.ref = c.ref
      if (c.targetId && this.partyIds.includes(c.targetId)) {
        if (c.targetId === c.actorId) entry.target = 'self'
        else { entry.target = 'weakest-ally'; entry.targetMember = c.targetId as MemberId }
      }
      plan[c.actorId as MemberId] = entry
    }
    return plan
  }

  /** Auto-Act: revive a fallen ally → heal a badly hurt one → strongest usable attack ability → ATK. */
  private autoActCommand(actorId: string): BattleCommand {
    const a = this.abilitySystem
    const attack: BattleCommand = { actorId, kind: 'attack', targetId: this.enemyByRule('lowest-hp-enemy') ?? undefined }
    if (!a) return attack
    const ally = this.allyDef(actorId)
    const kit = (ally ? ally.abilities.map(id => a.getDefinition(id)) : a.getAvailable('battle'))
      .filter((d): d is AbilityDefinition => !!d?.battle && !a.checkUsable(d.id, 'battle', actorId))
    const fallen = this.partyIds.find(p => this.isDownId(p))
    if (fallen) {
      const rev = kit.find(d => d.battle!.effects.some(e => e.kind === 'revive'))
      if (rev) return { actorId, kind: 'ability', ref: rev.id, targetId: fallen }
      if (this.itemSystem?.hasItem(REVIVE_ITEM)) return { actorId, kind: 'item', ref: REVIVE_ITEM, targetId: fallen }
    }
    const hurt = [...this.livingParty()].sort((x, y) => this.hpRatio(x) - this.hpRatio(y))[0]
    if (hurt && this.hpRatio(hurt) < 0.35) {
      const heal = kit.find(d => d.battle!.effects.some(e => e.kind === 'heal')
        && d.battle!.target !== 'enemy' && d.battle!.target !== 'all-enemies')
      if (heal) {
        const t = heal.battle!.target
        return { actorId, kind: 'ability', ref: heal.id, targetId: t === 'ally' ? hurt : undefined }
      }
    }
    const power = (d: AbilityDefinition) => d.battle!.effects.reduce((p, e) => p + (e.kind === 'damage' ? e.power : 0), 0)
    const strike = kit
      .filter(d => (d.battle!.target === 'enemy' || d.battle!.target === 'all-enemies') && power(d) > 0)
      .sort((x, y) => power(y) - power(x))[0]
    if (strike) {
      return strike.battle!.target === 'enemy'
        ? { actorId, kind: 'ability', ref: strike.id, targetId: this.enemyByRule('lowest-hp-enemy') ?? undefined }
        : { actorId, kind: 'ability', ref: strike.id }
    }
    return attack
  }

  /** Turn a macro entry into a concrete command; unusable entries fall back to ATK on the focus. */
  private commandFromMacro(actorId: string, entry: MacroEntry): BattleCommand {
    const fallback: BattleCommand = { actorId, kind: 'attack', targetId: this.enemyByRule('focus') ?? undefined }
    switch (entry.kind) {
      case 'guard': return { actorId, kind: 'guard' }
      case 'attack': return { actorId, kind: 'attack', targetId: this.enemyByRule(entry.target) ?? undefined }
      case 'ability': {
        const id = entry.ref
        const def = id ? this.abilitySystem?.getDefinition(id) : undefined
        if (!id || !def?.battle) return fallback
        const ally = this.allyDef(actorId)
        if (ally && !ally.abilities.includes(id)) return fallback
        if (this.abilitySystem?.checkUsable(id, 'battle', actorId)) return fallback
        const mode = def.battle.target
        if (mode === 'enemy') return { actorId, kind: 'ability', ref: id, targetId: this.enemyByRule(entry.target) ?? undefined }
        if (mode === 'fallen-ally') {
          const fallen = this.partyIds.find(p => this.isDownId(p))
          return fallen ? { actorId, kind: 'ability', ref: id, targetId: fallen } : fallback
        }
        if (mode === 'ally') return { actorId, kind: 'ability', ref: id, targetId: this.partyByRule(entry.target, actorId) }
        return { actorId, kind: 'ability', ref: id }
      }
      case 'item': {
        const id = entry.ref
        if (!id || !this.itemSystem?.hasItem(id)) return fallback
        if (id === REVIVE_ITEM) {
          const fallen = this.partyIds.find(p => this.isDownId(p))
          return fallen ? { actorId, kind: 'item', ref: id, targetId: fallen } : fallback
        }
        return { actorId, kind: 'item', ref: id, targetId: this.partyByRule(entry.target, actorId) }
      }
    }
  }

  private enemyByRule(rule: MacroTargetRule): string | null {
    const living = this.clusterNpcIds
    if (!living.length) return null
    if (rule === 'lowest-hp-enemy') return [...living].sort((a, b) => this.hpOf(a) - this.hpOf(b))[0]
    if (rule === 'highest-hp-enemy') return [...living].sort((a, b) => this.hpOf(b) - this.hpOf(a))[0]
    return this.resolveEnemyTarget(undefined)
  }

  private partyByRule(rule: MacroTargetRule, actorId: string): string {
    if (rule === 'self') return actorId
    const living = this.livingParty()
    return [...living].sort((a, b) => this.hpRatio(a) - this.hpRatio(b))[0] ?? actorId
  }

  // ── Shared battle helpers ────────────────────────────────────────────────

  /** Unit XZ vector from the commanding member toward the selected enemy. */
  private battleFacing(): THREE.Vector3 {
    if (!this.battlePlayerPos || !this.battleEnemyPos) return new THREE.Vector3(0, 0, 1)
    const f = this.battleEnemyPos.clone().sub(this.battlePlayerPos)
    f.y = 0
    return f.lengthSq() > 1e-6 ? f.normalize() : new THREE.Vector3(0, 0, 1)
  }

  private isBattleCameraBusy(): boolean {
    if (this.animSync?.busy) return true
    if (this.castPresenter?.busy) return true
    return this.cameraManager?.getBattleCameraController().busy ?? false
  }

  private isOpeningCinematicPlaying(): boolean {
    return this.cameraManager?.getBattleCameraController().openingPlaying ?? false
  }

  private isCommandInputBlocked(): boolean {
    if (this.isOpeningCinematicPlaying()) return true
    return this.attackSequencePlaying && this.isBattleCameraBusy()
  }

  /** Skip the playing action; `all` fast-forwards the rest of this side's actions too. */
  private skipBattleSequence(all = false): void {
    if (all && this.phase === 'resolving') this.fastForward = true
    this.animSync?.skip()
    this.castPresenter?.skip()
    this.cameraManager?.getBattleCameraController().skipSequence()
    this.attackSequencePlaying = false
  }

  private reconcileInputLock(): void {
    if (this.attackSequencePlaying && !this.isBattleCameraBusy()) {
      traceInputCommand({
        source: 'system',
        target: 'battle',
        command: 'reconcile-input-lock',
        result: 'executed',
        details: { staleAttackSequencePlaying: true }
      })
      this.attackSequencePlaying = false
    }
  }

  /**
   * Applies damage to any cluster enemy and handles its defeat (removal,
   * retargeting). Victory is checked by the turn queue after each action.
   */
  private applyEnemyDamage(npcId: string, damage: number): boolean {
    if (!this.clusterHPs.has(npcId)) return false
    const hp = Math.max(0, (this.clusterHPs.get(npcId) ?? 0) - damage)
    this.clusterHPs.set(npcId, hp)
    if (npcId === this.activeNpcId) this.enemyHP = hp
    if (hp > 0) return false

    const npcClass = this.npcSystem.getNPC(npcId)?.npcClass
    this.npcSystem.defeatNPC(npcId)
    this.aiSystem.disengageFromPlayer(npcId)
    try { this.charAnimSystem.crossfadeTo(npcId, 'death', 0.15) } catch (_) {}
    const idx = this.clusterNpcIds.indexOf(npcId)
    if (idx !== -1) this.clusterNpcIds.splice(idx, 1)
    this.clusterHPs.delete(npcId)
    this.defeatedThisBattle++
    if (npcClass) this.onEnemyDefeated?.(npcId, npcClass)

    if (this.clusterNpcIds.length > 0 && (npcId === this.activeNpcId || !this.clusterNpcIds.includes(this.activeNpcId ?? ''))) {
      this.selectedClusterIndex = Math.min(this.selectedClusterIndex, this.clusterNpcIds.length - 1)
      this.activeNpcId = this.clusterNpcIds[this.selectedClusterIndex]
      this.enemyHP = this.clusterHPs.get(this.activeNpcId) ?? 0
      this.updateBattleTarget()
    }
    return true
  }

  /** Ends the battle in victory when no enemies remain. Returns true if it did. */
  private checkAllEnemiesDefeated(text: string): boolean {
    if (this.clusterNpcIds.length > 0 || this.phase === 'ended') return this.phase === 'ended'
    this.phase = 'ended'
    this.attackSequencePlaying = false
    this.statusText = text
    this.renderBattleOverlay()
    this.startVictoryEvent()
    return true
  }

  /** Every party member down → the battle is lost: Game Over, back to the title screen. */
  private checkPartyDefeated(): boolean {
    if (this.phase === 'ended') return true
    if (this.livingParty().length > 0) return false
    this.phase = 'ended'
    this.statusText = this.partyIds.length > 1 ? 'Your party has fallen.' : 'You were overwhelmed.'
    this.renderBattleOverlay()
    this.startGameOverSequence()
    return true
  }

  // ── Abilities / rings ────────────────────────────────────────────────────

  private getEnemyTarget(npcId: string): BattleTarget {
    let status = this.enemyStatus.get(npcId)
    if (!status) {
      status = new CombatantStatus()
      this.enemyStatus.set(npcId, status)
    }
    return {
      id: npcId,
      name: npcId,
      side: 'enemy',
      element: elementForId(npcId),
      status,
      getHP: () => this.clusterHPs.get(npcId) ?? 0,
      getMaxHP: () => this.enemyMaxHP.get(npcId) ?? 1,
      isDown: () => !this.clusterHPs.has(npcId) || (this.clusterHPs.get(npcId) ?? 0) <= 0,
    }
  }

  private buildAbilityContext(enemyId?: string, allyId?: string): BattleAbilityContext {
    return {
      getSelectedEnemy: () => {
        const id = enemyId && this.clusterNpcIds.includes(enemyId) ? enemyId : this.activeNpcId
        return id ? this.getEnemyTarget(id) : null
      },
      getEnemies: () => this.clusterNpcIds.map(id => this.getEnemyTarget(id)),
      damageEnemy: (t, amount) => { this.applyEnemyDamage(t.id, amount) },
      getSelectedAlly: () => (allyId ? this.memberTarget(allyId) : null),
    }
  }

  private performAbilityAction(): void {
    const actor = this.currentMemberId()
    if (!this.abilitySystem || !this.inventoryDisplay || !actor) {
      this.statusText = 'Abilities are not available yet.'
      this.renderBattleOverlay()
      return
    }
    this.openBattleQuickMenu('abilities')
  }

  /** The current ally's signature abilities as ring entries (their own EP). */
  private allyAbilityEntries(allyId: AllyId): QuickAbilityEntry[] {
    const a = this.abilitySystem
    if (!a) return []
    return ALLY_DEFS[allyId].abilities
      .map(id => a.getDefinition(id))
      .filter((d): d is NonNullable<typeof d> => !!d?.battle)
      .map(def => ({
        id: def.id, name: def.name, icon: def.icon,
        color: ELEMENT_RING_COLORS[def.element] ?? 0xeeeeff,
        cost: def.cost,
        summary: def.battle!.summary,
        blockedReason: a.checkUsable(def.id, 'battle', allyId),
      }))
  }

  /** ITM opens the Items ring, ABL the Abilities ring — centred on the member whose turn it is. */
  private openBattleQuickMenu(tier: 'items' | 'abilities'): void {
    if (!this.inventoryDisplay || this.inventoryDisplay.isInventoryActive()) return
    const actor = this.currentMemberId()
    if (!actor) return
    this.statusText = tier === 'abilities' ? `${this.nameOf(actor)} — choose an ability…` : `${this.nameOf(actor)} — choose an item…`
    this.renderBattleOverlay()
    const ally = this.allyDef(actor)
    const home = this.feetOf(actor)
    const facing = this.battleFacing()
    this.inventoryDisplay.open('battle', undefined, {
      startTier: tier,
      tiers: [tier],
      onResult: result => this.handleQuickMenuResult(result),
      ...(ally && home ? {
        anchor: { position: home, yaw: Math.atan2(facing.x, facing.z) },
        abilityEntries: this.allyAbilityEntries(ally.id),
        epLabel: `${ally.name} EP ${Math.floor(this.partyRoster?.getEP(ally.id) ?? 0)}/${ally.stats.maxEP}`,
      } : {}),
    })
  }

  private handleQuickMenuResult(result: QuickMenuResult): void {
    if (!this.isActive || this.phase !== 'player-turn') return
    if (result.type === 'ability') {
      const blocked = this.abilitySystem?.checkUsable(result.abilityId, 'battle', this.currentMemberId() ?? undefined)
      if (blocked) {
        this.statusText = blocked
        this.soundSystem?.playUISfx('dud')
        this.renderBattleOverlay()
        return
      }
      this.beginTargetedCommand({ kind: 'ability', id: result.abilityId })
      return
    }
    if (result.type === 'item') {
      this.beginTargetedCommand({ kind: 'item', id: result.itemId })
      return
    }
    this.statusText = this.commandPrompt()
    this.renderBattleOverlay()
  }

  /**
   * Public so debug tools / the field ring can queue an ability for the
   * member whose command is being chosen.
   */
  castBattleAbility(id: string): boolean {
    if (!this.isActive || this.phase !== 'player-turn' || !this.abilitySystem) return false
    const blocked = this.abilitySystem.checkUsable(id, 'battle', this.currentMemberId() ?? undefined)
    if (blocked) {
      this.statusText = blocked
      this.renderBattleOverlay()
      return false
    }
    this.beginTargetedCommand({ kind: 'ability', id })
    return true
  }

  /** End of round: poison ticks and status durations. Returns narration. */
  private finishRound(): string {
    const a = this.abilitySystem
    if (!a) return ''
    const enemies = this.clusterNpcIds.map(id => this.getEnemyTarget(id))
    const msgs = a.endRound(enemies, (t, amt) => { this.applyEnemyDamage(t.id, amt) })
    this.renderPartyPanel()
    return msgs.join(' ')
  }

  private performItemAction(): void {
    if (!this.itemSystem) {
      this.statusText = 'Items are not available yet.'
      this.renderBattleOverlay()
      return
    }
    const usable = this.itemSystem.getInventory().filter(s => s.item.usableIn === 'any' || s.item.usableIn === 'battle')
    if (usable.length === 0) {
      this.statusText = 'No usable items.'
      this.soundSystem?.playUISfx('dud')
      this.renderBattleOverlay()
      return
    }
    this.openBattleQuickMenu('items')
  }

  private leaveBattle(applyCooldown: boolean): void {
    if (!this.isActive) return
    this.dodgeTokens.clear()

    const resolvedNpcId = this.activeNpcId
    if (applyCooldown && resolvedNpcId) {
      this.npcSystem.setInteractionCooldown(resolvedNpcId, this.recentBattleCooldownMs)
      this.aiSystem.disengageFromPlayer(resolvedNpcId)
    }

    this.isActive = false
    this.battleToken++
    this.activeNpcId = null
    this.phase = 'player-turn'
    this.highlightedActionIndex = 0
    this.guarding.clear()
    this.queuedCommands = []
    this.commandOrder = []
    this.roundPending = false
    this.autoMenu = null
    this.autoMode = null
    this.planning = false
    if (this.autoTimer !== null) { window.clearTimeout(this.autoTimer); this.autoTimer = null }
    this.actingId = null
    this.actingTargetId = null
    if (this.inventoryDisplay?.isInventoryActive()) this.inventoryDisplay.close()
    this.exitTargetSelect()
    this.abilitySystem?.onBattleEnd()
    this.enemyStatus.clear()
    this.finishPartyAfterBattle()
    this.emitLifecycle('end')

    this.attackSequencePlaying = false
    this.animSync?.abort()
    this.castPresenter?.cancel()
    this.targetMarker?.stop()
    this.targetMarker = null
    this.battlePlayerPos = null
    this.battleEnemyPos = null
    this.restoreClusterPositions()
    this.restorePlayerPositionAfterBattle()
    // Allies fall back in behind the player.
    this.aiSystem.setPartyFrozen(false)
    if (this.playerController) {
      this.aiSystem.setPlayerPosition(this.playerController.getPosition())
      this.aiSystem.setPlayerYaw(this.playerController.getFacingYaw())
    }
    this.aiSystem.regroupParty()
    this.partyPositions.clear()
    this.aiSystem.releaseCluster(this.clusterNpcIds)
    this.clusterNpcIds = []
    this.selectedClusterIndex = 0
    this.exitTargetSelect()
    this.clusterPositions.clear()
    this.clusterOriginalPositions.clear()
    this.clusterHPs.clear()
    this.playerController?.clearForcedFacingTarget()
    this.hideBattleOverlay()
    console.log(`⚔️ Battle end: npc=${resolvedNpcId ?? 'none'}, applyCooldown=${applyCooldown}, cameraModeBeforeExit=${this.cameraManager?.getCurrentMode() ?? 'none'}`)
    // Victory / defeat already swapped the battle loop for their tune; any other
    // exit (escape, talked down, forced end) gets the escape tune.
    if (!this.endTunePlayed) this.soundSystem?.endBattleMusic('escape')
    this.endTunePlayed = false
    this.soundSystem?.resumeAreaMusicAfterJingle(1.5)
    this.cameraManager?.exitBattleMode()
  }

  /** True once the victory / defeat tune replaced the battle loop this battle. */
  private endTunePlayed = false
  /** Set by startVictoryEvent: fallen allies get back up with 1 HP after a win. */
  private wonBattle = false

  /**
   * After a win every fallen ally returns at 1 HP. After an escape or a
   * peaceful end fallen allies stay down until revived (item / ability);
   * the Player is never left at 0 HP in the field.
   */
  private finishPartyAfterBattle(): void {
    if (this.gameOverActive) return
    if (this.wonBattle) this.partyRoster?.reviveFallen()
    if (this.playerHP <= 0) this.playerHP = 1
    this.wonBattle = false
    for (const id of this.partyIds) {
      if (id === 'player' || this.hpOf(id) > 0) this.anim(id, 'idle', 0.3)
    }
    this.anim('player', 'idle', 0.3)
  }

  private startVictoryEvent(): void {
    if (this.victoryActive || !this.scene || !this.playerController || !this.cameraManager) {
      if (!this.victoryActive && !this.endTunePlayed) {
        this.soundSystem?.endBattleMusic('victory')
        this.endTunePlayed = true
      }
      this.leaveBattle(true)
      return
    }

    this.victoryActive = true
    this.wonBattle = true
    this.hideBattleOverlay()
    this.soundSystem?.endBattleMusic('victory')
    this.endTunePlayed = true
    // Fallen allies get back up with 1 HP for the celebration.
    this.partyRoster?.reviveFallen()
    if (this.playerHP <= 0) this.playerHP = 1
    for (const id of this.partyIds) this.anim(id, 'wave', 0.25)

    // Victory Pose shot — heroic framing on the player while the title banner shows.
    if (this.cameraManager.isInBattleMode()) {
      this.cameraManager.getBattleCameraController().cutTo('victoryPose')
    }
    try { this.charAnimSystem.crossfadeTo('player', 'wave', 0.25) } catch (_) {}

    const defeatedCount = Math.max(1, this.clusterOriginalPositions.size)
    const earnedExperience = defeatedCount * this.victoryParams.expPerEnemy
    // Gold: 3–6 coins per defeated enemy, shared by the party.
    let gold = 0
    for (let i = 0; i < defeatedCount; i++) gold += 3 + Math.floor(Math.random() * 4)
    if (gold > 0) this.itemSystem?.addItem('gold_coin', gold)
    this.lastGoldEarned = gold

    const title = this.createVictoryOverlay()
    title.innerHTML = '<div data-victory-title>Victory!</div>'
    const titleElement = title.firstElementChild as HTMLDivElement
    titleElement.style.cssText =
      'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
      `color:#fff8dc;font-family:${FONTS.script};font-size:clamp(86px,21vw,300px);font-weight:bold;` +
      'letter-spacing:0;text-shadow:0 0 24px rgba(255,211,106,0.7),0 4px 18px rgba(0,0,0,0.9);'
    title.style.opacity = '1'

    this.victoryTimer = window.setTimeout(() => {
      title.style.opacity = '0'
      this.victoryTimer = window.setTimeout(() => {
        this.showVictoryStats(earnedExperience)
      }, this.victoryParams.fadeDuration * 1000)
    }, this.victoryParams.titleDuration * 1000)
  }

  private lastGoldEarned = 0

  private showVictoryStats(earnedExperience: number): void {
    if (!this.scene || !this.playerController || !this.cameraManager || !this.victoryOverlay) return

    const playerMesh = this.playerController.getMesh()
    const playerUuids = new Set<string>()
    playerMesh.traverse(object => playerUuids.add(object.uuid))
    // Party allies stay visible with the player on the stats screen.
    const allyModels = this.partyIds.filter(id => id !== 'player')
      .map(id => this.npcSystem.getNPC(this.animIdOf(id))?.model)
      .filter((m): m is THREE.Group => !!m)
    for (const m of allyModels) {
      m.traverse(object => playerUuids.add(object.uuid))
      let parent = m.parent
      while (parent && parent !== this.scene) { playerUuids.add(parent.uuid); parent = parent.parent }
    }
    this.victorySavedVisibility.clear()
    this.scene.traverse(object => {
      if (object === this.scene || playerUuids.has(object.uuid)) return
      this.victorySavedVisibility.set(object.uuid, object.visible)
      object.visible = false
    })
    playerMesh.visible = true
    playerMesh.traverse(object => { object.visible = true })
    for (const m of allyModels) m.traverse(object => { object.visible = true })

    this.victorySavedBackground = this.scene.background as THREE.Color | THREE.Texture | null
    this.scene.background = new THREE.Color(0x000000)
    this.setOceanVisible?.(false)
    this.victoryAmbient = new THREE.AmbientLight(0xffffff, 0.8)
    this.scene.add(this.victoryAmbient)
    this.cameraManager.enterMenuMode(this.playerController.getPosition(), this.playerController.getFacingYaw())

    const startExperience = this.experience
    const endExperience = startExperience + earnedExperience
    this.victoryOverlay.innerHTML =
      '<div data-victory-stats>' +
        `<div style="color:#fff8dc;font-family:${FONTS.script};font-size:clamp(52px,11vw,130px);font-weight:bold;line-height:1;">Victory!</div>` +
        `<div style="margin-top:18px;color:#ffd866;font-size:clamp(16px,3vw,28px);letter-spacing:2px;">+${earnedExperience} EXP${this.lastGoldEarned ? `  ·  +${this.lastGoldEarned} 🪙` : ''}</div>` +
        (this.partyIds.length > 1 ? `<div style="margin-top:6px;color:#d8d2c0;font-size:clamp(12px,2vw,16px);letter-spacing:1px;">${this.partyIds.map(id => id === 'player' ? 'You' : this.nameOf(id)).join(' · ')}</div>` : '') +
        '<div data-victory-exp style="margin-top:10px;color:#eefcff;font-size:clamp(26px,5vw,52px);font-weight:bold;font-variant-numeric:tabular-nums;"></div>' +
        `<div style="margin-top:8px;color:#b9d0d8;font-size:clamp(13px,2vw,18px);letter-spacing:2px;">LEVEL ${this.playerLevel}</div>` +
      '</div>'
    const stats = this.victoryOverlay.firstElementChild as HTMLDivElement
    stats.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding:max(8vh,56px) 24px 0;text-align:center;'
    this.victoryOverlay.style.opacity = '1'

    const expElement = this.victoryOverlay.querySelector('[data-victory-exp]') as HTMLDivElement
    const duration = 1100
    const startedAt = performance.now()
    const countExperience = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration)
      const currentExperience = Math.round(startExperience + (endExperience - startExperience) * progress)
      expElement.textContent = `EXP ${currentExperience} / ${this.victoryParams.expForNextLevel}`
      if (progress < 1) {
        requestAnimationFrame(countExperience)
        return
      }
      this.experience = endExperience
      while (this.experience >= this.victoryParams.expForNextLevel) {
        this.experience -= this.victoryParams.expForNextLevel
        this.playerLevel++
      }
      // Stats updated — quick sparkle tune before returning to the field tune.
      this.soundSystem?.playJingle('stats')
      this.victoryTimer = window.setTimeout(() => this.finishVictoryEvent(), 1400)
    }
    requestAnimationFrame(countExperience)
  }

  private createVictoryOverlay(): HTMLDivElement {
    if (!this.victoryOverlay) {
      this.victoryOverlay = document.createElement('div')
      this.victoryOverlay.id = 'battle-victory-overlay'
      this.victoryOverlay.style.cssText =
        'position:fixed;inset:0;z-index:12200;pointer-events:none;opacity:0;' +
        `transition:opacity ${this.victoryParams.fadeDuration}s ease;background:rgba(0,0,0,0.06);` +
        'font-family:"Courier New",monospace;'
      document.body.appendChild(this.victoryOverlay)
    }
    return this.victoryOverlay
  }

  private finishVictoryEvent(): void {
    if (!this.victoryActive) return
    if (this.victoryTimer !== null) window.clearTimeout(this.victoryTimer)
    this.victoryTimer = null
    this.victoryOverlay?.remove()
    this.victoryOverlay = null
    this.victorySavedVisibility.forEach((visible, uuid) => {
      const object = this.scene?.getObjectByProperty('uuid', uuid)
      if (object) object.visible = visible
    })
    this.victorySavedVisibility.clear()
    if (this.scene) this.scene.background = this.victorySavedBackground
    this.victorySavedBackground = null
    this.setOceanVisible?.(true)
    if (this.victoryAmbient) {
      this.scene?.remove(this.victoryAmbient)
      this.victoryAmbient.dispose()
      this.victoryAmbient = null
    }
    this.victoryActive = false
    this.cameraManager?.exitVictoryMode()
    this.leaveBattle(true)
  }

  /**
   * Every frame: party members face the focused enemy (or their target while
   * acting); enemies face the party (or their target while attacking).
   */
  private syncBattleFacing(): void {
    if (!this.playerController || !this.isActive) return
    const focus = this.activeNpcId ? (this.clusterPositions.get(this.activeNpcId) ?? null) : null
    const partyCenter = new THREE.Vector3()
    let n = 0
    for (const id of this.partyIds) { const p = this.feetOf(id); if (p) { partyCenter.add(p); n++ } }
    if (n) partyCenter.divideScalar(n)

    const lookTarget = (id: string): THREE.Vector3 | null => {
      if (id === this.actingId && this.actingTargetId) return this.homeOf(this.actingTargetId)
      if (this.isPartyId(id)) {
        // While an enemy attacks this member, face the attacker.
        if (this.actingTargetId === id && this.actingId && !this.isPartyId(this.actingId)) return this.homeOf(this.actingId)
        return focus
      }
      if (this.actingTargetId === id && this.actingId) return this.homeOf(this.actingId)
      return n ? partyCenter : null
    }

    const playerLook = lookTarget('player')
    if (playerLook) this.playerController.setForcedFacingTarget(playerLook)

    const face = (npcId: string, from: THREE.Vector3, to: THREE.Vector3 | null) => {
      if (!to) return
      const npc = this.npcSystem.getNPC(npcId)
      if (!npc) return
      const dx = to.x - from.x, dz = to.z - from.z
      if (dx * dx + dz * dz > 0.0001) npc.rotation = Math.atan2(dx, dz)
    }
    for (const id of this.partyIds) {
      if (id === 'player' || this.isDownId(id)) continue
      const npc = this.npcSystem.getNPC(this.animIdOf(id))
      if (npc) face(npc.id, npc.position, lookTarget(id))
    }
    for (const id of this.clusterNpcIds) {
      const npc = this.npcSystem.getNPC(id)
      if (npc) face(id, npc.position, lookTarget(id))
    }
  }

  // ── Staging ──────────────────────────────────────────────────────────────

  /**
   * Party on one side, enemies on the other, battleStandingDistance apart.
   * The Player takes the centre slot; allies fan out alternately right / left.
   *
   * Re-staging: the natural layout (along the player → enemy line) is scored
   * for clear ground (see scoreLayout). When it starts against a wall, on a
   * slope or at the water's edge, nearby turns and shifts of the whole layout
   * are tried and the cleanest one is used. The player returns to where the
   * fight began afterwards, so moving the fight never strands anyone.
   */
  private stageClusterBattlePositions(): void {
    if (!this.playerController || this.stagedPlayerStartPosition) return

    const primaryNpc = this.npcSystem.getNPC(this.clusterNpcIds[0])
    if (!primaryNpc) return

    const currentPlayerPos = this.playerController.getPosition()
    const toNpc = primaryNpc.position.clone().sub(currentPlayerPos)
    toNpc.y = 0
    if (toNpc.lengthSq() < 0.0001) toNpc.set(0, 0, 1)
    else toNpc.normalize()

    const midpoint = currentPlayerPos.clone().lerp(primaryNpc.position, 0.5)
    midpoint.y = currentPlayerPos.y

    const feetY = currentPlayerPos.y - PLAYER_HALF_HEIGHT
    let layout = this.layoutSlots(midpoint, toNpc)
    let ground = false
    const t0 = performance.now()
    const natural = this.restage && this.groundAt ? this.scoreLayout(layout, feetY, Infinity) : 0
    let report = `natural layout clear (score ${natural.toFixed(1)})`
    if (natural > 0) {
      const best = this.findClearLayout(midpoint, toNpc, feetY, natural)
      if (best) {
        layout = best.layout
        ground = true
        report = `re-staged: turned ${best.turnDeg}°, shifted ${best.shift.toFixed(1)} m, score ${natural.toFixed(1)} → ${best.score.toFixed(1)}`
      } else {
        report = `natural layout kept (score ${natural.toFixed(1)}, nothing clearer nearby)`
      }
    }
    this.stagingReport = `${report} · ${(performance.now() - t0).toFixed(1)} ms`
    const axis = layout.axis

    const playerBattlePos = layout.player.clone()
    playerBattlePos.y = ground ? (this.groundY(layout.player, feetY) ?? feetY) + PLAYER_HALF_HEIGHT : currentPlayerPos.y

    this.stagedPlayerStartPosition = currentPlayerPos.clone()
    this.battlePlayerPos = playerBattlePos.clone()
    this.playerController.setPosition(playerBattlePos)
    this.partyPositions.clear()
    this.partyPositions.set('player', playerBattlePos.clone())

    // Allies: +1, −1, +2 … party spacing from the player.
    const allies = this.partyIds.filter(id => id !== 'player')
    allies.forEach((id, i) => {
      const npc = this.npcSystem.getNPC(this.animIdOf(id))
      if (!npc) return
      const pos = layout.allies[i].clone()
      const floorY = ground ? playerBattlePos.y - PLAYER_HALF_HEIGHT : feetY
      const g = this.groundAt?.(pos.x, pos.z, floorY + 1 + PLAYER_HALF_HEIGHT) ?? -Infinity
      pos.y = g > -Infinity && Math.abs(g - floorY) < 3 ? g : floorY
      npc.position.copy(pos)
      npc.model.position.copy(pos)
      npc.velocity.set(0, 0, 0)
      npc.animParams.speed = 0
      npc.rotation = Math.atan2(axis.x, axis.z)
      this.partyPositions.set(id, pos.clone())
      if (this.hpOf(id) <= 0) this.anim(id, 'death', 0.01)
      else this.anim(id, 'idle', 0.2)
    })

    // Cluster NPCs in a line perpendicular to the party→enemy axis
    for (let i = 0; i < this.clusterNpcIds.length; i++) {
      const npc = this.npcSystem.getNPC(this.clusterNpcIds[i])
      if (!npc) continue
      const enemyPos = layout.enemies[i].clone()
      enemyPos.y = ground ? (this.groundY(enemyPos, feetY) ?? npc.position.y) : npc.position.y
      npc.position.copy(enemyPos)
      npc.model.position.copy(enemyPos)
      this.clusterPositions.set(this.clusterNpcIds[i], enemyPos.clone())
    }

    // Set camera enemy target to the selected NPC
    const selectedId = this.clusterNpcIds[this.selectedClusterIndex]
    this.battleEnemyPos = this.clusterPositions.get(selectedId) ?? null

    console.log(
      `⚔️ Staging: party ${this.partyIds.length}, enemies ${this.clusterNpcIds.length}, ${this.battleStandingDistance}u apart; ` +
      `player at (${playerBattlePos.x.toFixed(2)}, ${playerBattlePos.y.toFixed(2)}, ${playerBattlePos.z.toFixed(2)}) · ${this.stagingReport}`
    )
  }

  /** Slot positions (XZ; y = midpoint y) for a layout centred on `mid`, party facing along `axis`. */
  private layoutSlots(mid: THREE.Vector3, axis: THREE.Vector3): StagingLayout {
    const halfDist = this.battleStandingDistance / 2
    const right = new THREE.Vector3(-axis.z, 0, axis.x)
    const player = mid.clone().addScaledVector(axis, -halfDist)
    const allyCount = this.partyIds.filter(id => id !== 'player').length
    const allies: THREE.Vector3[] = []
    for (let i = 0; i < allyCount; i++) {
      const k = Math.floor(i / 2) + 1
      const offset = (i % 2 === 0 ? 1 : -1) * k * this.partySpacing
      allies.push(player.clone().addScaledVector(right, offset).addScaledVector(axis, -0.6 * k))
    }
    const centerIndex = (this.clusterNpcIds.length - 1) / 2
    const enemies = this.clusterNpcIds.map((_, i) =>
      mid.clone().addScaledVector(axis, halfDist).addScaledVector(right, (i - centerIndex) * this.clusterSpacing))
    return { mid: mid.clone(), axis: axis.clone(), right, player, allies, enemies }
  }

  /** Dry ground height under `p` near the fight's floor level, or null (none, a cliff, or water). */
  private groundY(p: THREE.Vector3, feetY: number): number | null {
    const g = this.groundAt?.(p.x, p.z, feetY + STAGING.probeUp) ?? -Infinity
    if (!(g > -Infinity) || Math.abs(g - feetY) > STAGING.maxStep) return null
    const w = this.waterAt?.(p.x, p.z)
    if (w != null && g < w + 0.25) return null
    return g
  }

  /**
   * Badness of a layout (0 = clear). Each standing slot needs dry, level ground
   * near the fight's floor (3 per bad slot) and an unblocked line to the centre
   * (2: no wall splitting the fight). Camera room counts 1 per blocked probe:
   * the over-shoulder spots behind each side and the flanks of the centre,
   * where the battle shots place the camera. Stops counting past `limit`.
   */
  private scoreLayout(l: StagingLayout, feetY: number, limit: number): number {
    const slots = [l.player, ...l.allies, ...l.enemies]
    let bad = 0
    const floor = (p: THREE.Vector3) => this.groundY(p, feetY)
    for (const p of slots) if (floor(p) === null) bad += 3
    if (bad >= limit || !this.cameraManager) return bad

    const eye = (p: THREE.Vector3, g: number | null) => new THREE.Vector3(p.x, (g ?? feetY) + STAGING.eyeHeight, p.z)
    const midEye = eye(l.mid, floor(l.mid))
    for (const p of slots) {
      if (!this.cameraManager.isLevelLineClear(midEye, eye(p, floor(p)))) bad += 2
      if (bad >= limit) return bad
    }

    const r = STAGING.cameraRoom
    const partyEye = eye(l.player, floor(l.player))
    const enemyCentre = l.mid.clone().addScaledVector(l.axis, this.battleStandingDistance / 2)
    const enemyEye = eye(enemyCentre, floor(enemyCentre))
    const probes: Array<[THREE.Vector3, THREE.Vector3]> = []
    for (const side of [1, -1]) {
      // Over the party's shoulder, over the enemy's shoulder, and the side-on wide shot
      probes.push([partyEye, partyEye.clone().addScaledVector(l.axis, -r * 0.7).addScaledVector(l.right, side * r * 0.7)])
      probes.push([enemyEye, enemyEye.clone().addScaledVector(l.axis, r * 0.7).addScaledVector(l.right, side * r * 0.7)])
      probes.push([midEye, midEye.clone().addScaledVector(l.right, side * r * 1.2)])
    }
    for (const [from, to] of probes) {
      to.y += 0.6
      if (!this.cameraManager.isLevelLineClear(from, to)) bad += 1
      if (bad >= limit) return bad
    }
    return bad
  }

  /**
   * Search turns of the battle axis and shifts of the layout centre for a
   * cleaner layout than the natural one (score `natural`). Small moves win
   * ties: each metre of shift and each 30° of turn adds a little cost.
   */
  private findClearLayout(mid: THREE.Vector3, axis: THREE.Vector3, feetY: number, natural: number):
    { layout: StagingLayout; score: number; turnDeg: number; shift: number } | null {
    let best: { layout: StagingLayout; score: number; turnDeg: number; shift: number; cost: number } | null = null
    const up = new THREE.Vector3(0, 1, 0)
    const centres: Array<{ c: THREE.Vector3; shift: number }> = [{ c: mid.clone(), shift: 0 }]
    for (const r of STAGING.shifts) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2
        const c = mid.clone().add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r))
        const g = this.groundY(c, feetY)
        if (g === null) continue
        // Only to places reachable on foot from the original centre (no wall between)
        const from = new THREE.Vector3(mid.x, feetY + STAGING.eyeHeight, mid.z)
        if (this.cameraManager && !this.cameraManager.isLevelLineClear(from, new THREE.Vector3(c.x, g + STAGING.eyeHeight, c.z))) continue
        centres.push({ c, shift: r })
      }
    }
    for (const { c, shift } of centres) {
      for (const turnDeg of STAGING.turns) {
        if (shift === 0 && turnDeg === 0) continue
        const cost0 = shift * STAGING.shiftCost + (Math.abs(turnDeg) / 30) * STAGING.turnCost
        const limit = Math.min(natural, best ? best.cost - cost0 : Infinity)
        if (limit <= 0) continue
        const ax = axis.clone().applyAxisAngle(up, THREE.MathUtils.degToRad(turnDeg))
        const layout = this.layoutSlots(c, ax)
        const score = this.scoreLayout(layout, feetY, limit)
        if (score >= limit) continue
        const cost = score + cost0
        if (!best || cost < best.cost) best = { layout, score, turnDeg, shift, cost }
        if (score === 0 && shift === 0) break   // clear by turning only: no need to try bigger turns here
      }
      if (best && best.score === 0 && best.shift <= shift) break
    }
    return best && best.score < natural ? best : null
  }

  /** Restore all cluster NPCs to their original (pre-battle) positions. */
  private restoreClusterPositions(): void {
    for (const [id, origPos] of this.clusterOriginalPositions) {
      const npc = this.npcSystem.getNPC(id)
      if (npc && !this.npcSystem.isDefeated(id)) {
        npc.position.copy(origPos)
        npc.model.position.copy(origPos)
      }
    }
  }

  /** Switch the active battle target to the currently selected cluster NPC. */
  /**
   * Point the battle at the selected cluster enemy. `animated` (player picking a
   * target with ◀▶) sweeps the camera onto the new enemy and back so the change
   * of target reads clearly; mid-sequence retargets (a defeat) just snap.
   */
  private updateBattleTarget(animated = false): void {
    const selectedId = this.clusterNpcIds[this.selectedClusterIndex]
    if (!selectedId) return

    const changed = selectedId !== this.activeNpcId
    this.activeNpcId = selectedId
    this.enemyHP = this.clusterHPs.get(selectedId) ?? 0
    this.battleEnemyPos = this.clusterPositions.get(selectedId) ?? null

    // Camera follows the focus only while commands are being chosen — during
    // actions each shot frames its own actor / target pair.
    if (this.phase === 'player-turn' && this.battlePlayerPos && this.battleEnemyPos && this.cameraManager) {
      if (animated && changed && this.cameraManager.isInBattleMode() && !this.isBattleCameraBusy()) {
        // In target select the camera stays on the candidate; on the action bar it returns to the player.
        this.cameraManager.getBattleCameraController().retarget(this.battlePlayerPos, this.battleEnemyPos, {
          focusShot: 'targetReaction',
          focusIds: this.focusIdsFor(this.currentMemberId() ?? 'player', selectedId),
          returnShot: this.selectStep === 'target' ? null : 'attackerFocus',
          duration: 0.4,
          hold: 0.3,
        })
      } else {
        this.cameraManager.updateBattlePositions(this.battlePlayerPos, this.battleEnemyPos, this.focusIdsFor(this.currentMemberId() ?? 'player', selectedId))
      }
    }
    this.syncTargetMarker(animated)
    this.syncBattleFacing()
  }

  /** Pulsing ground ring under the selected enemy (created on demand, glides on retarget). */
  private syncTargetMarker(animated: boolean): void {
    if (!this.vfx || !this.isActive || !this.battleEnemyPos) return
    if (!this.targetMarker || this.targetMarker.done) {
      this.targetMarker = this.vfx.targetMarker(this.battleEnemyPos, { color: 0xff6b6b, color2: 0xffd866 }, 1.1)
      return
    }
    this.targetMarker.moveTo(this.battleEnemyPos, animated ? 0.35 : 0.01)
  }

  /**
   * Cycle the cluster NPC selection (left/right).
   * Returns true if input was consumed.
   */
  public handleClusterNavigate(dir: number, source: InputTraceSource = 'system'): boolean {
    if (!this.isActive || this.clusterNpcIds.length <= 1) {
      traceInputCommand({ source, target: 'battle', command: dir > 0 ? 'cluster-right' : 'cluster-left', result: 'ignored' })
      return false
    }
    if (this.isCommandInputBlocked()) {
      traceInputCommand({ source, target: 'battle', command: dir > 0 ? 'cluster-right' : 'cluster-left', result: 'blocked' })
      return true
    }
    this.selectedClusterIndex =
      (this.selectedClusterIndex + dir + this.clusterNpcIds.length) % this.clusterNpcIds.length
    this.updateBattleTarget(true)
    this.renderBattleOverlay()
    traceInputCommand({
      source, target: 'battle',
      command: dir > 0 ? 'cluster-right' : 'cluster-left',
      result: 'consumed',
      details: { selectedNpc: this.activeNpcId, index: this.selectedClusterIndex, total: this.clusterNpcIds.length }
    })
    return true
  }

  /** How many NPCs are in the current battle cluster. */
  public getClusterSize(): number {
    return this.clusterNpcIds.length
  }

  private restorePlayerPositionAfterBattle(): void {
    if (!this.playerController || !this.stagedPlayerStartPosition) return

    const restorePosition = this.stagedPlayerStartPosition.clone()
    this.stagedPlayerStartPosition = null
    this.playerController.setPosition(restorePosition)
    console.log(
      `⚔️ Battle restore: player returned to (${restorePosition.x.toFixed(2)}, ${restorePosition.y.toFixed(2)}, ${restorePosition.z.toFixed(2)})`
    )
  }

  /**
   * Battle keyboard: A/D (←/→) move the action highlight or the target cursor,
   * W/S are aliases. Confirm (K) arrives through PlayerController's universal
   * confirm → handleConfirmActionButton(). J opens the Macro picker, I toggles
   * Auto battle.
   */
  private handleKey(e: KeyboardEvent): void {
    if (!this.isActive) return

    if (this.gameOverActive) {
      if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') {
        e.preventDefault()
        this.restartGame()
      }
      return
    }

    if (this.victoryActive) return

    // The quick menu owns input while open during battle.
    if (this.inventoryDisplay?.isInventoryActive()) return

    if (this.phase === 'ended') return

    if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault()
      this.onPauseRequest?.()
      return
    }

    // J / I (gamepad X / Y): Macro picker and Auto battle.
    if ((e.code === 'KeyJ' || e.code === 'KeyX') && !e.repeat) { e.preventDefault(); this.handleMacroInput('keyboard'); return }
    if ((e.code === 'KeyI' || e.code === 'KeyZ') && !e.repeat) { e.preventDefault(); return } // AUTO lives in the J / AUT menu now

    if (this.phase !== 'player-turn') return

    const dir =
      e.code === 'ArrowLeft' || e.code === 'KeyA' || e.code === 'ArrowUp' || e.code === 'KeyW' ? -1 :
      e.code === 'ArrowRight' || e.code === 'KeyD' || e.code === 'ArrowDown' || e.code === 'KeyS' ? 1 : 0
    if (dir !== 0) {
      e.preventDefault()
      this.handleHorizontalInput(dir, 'keyboard')
    }
  }

  private cycleChoice(dir: number): void {
    this.highlightedActionIndex =
      (this.highlightedActionIndex + dir + this.menuActions.length) % this.menuActions.length
    this.soundSystem?.playUISfx('hover')
    this.renderBattleOverlay()
  }

  /** Party HP / EP rows plus the focused enemy line (top box). */
  private renderPartyPanel(): void {
    if (!this.partyPanel || !this.isActive) return
    const commanding = this.currentMemberId()
    this.partyPanel.innerHTML = this.partyIds.map(id => {
      const hp = Math.max(0, Math.round(this.hpOf(id)))
      const max = Math.max(1, this.maxHpOf(id))
      const pct = Math.max(0, Math.min(1, hp / max)) * 100
      const down = hp <= 0
      const member = this.memberTarget(id)
      const ep = member && this.abilitySystem ? this.abilitySystem.getMemberEP(member) : null
      const maxEp = member?.getMaxEP ? member.getMaxEP() : this.abilitySystem?.getMaxEP()
      const status = member?.status.describe() ?? ''
      const active = id === commanding || id === this.actingId
      const color = this.colorOf(id)
      const bar = pct <= 25 ? '#e0504a' : pct <= 50 ? '#e8a25c' : color
      const queued = this.queuedCommands.find(c => c.actorId === id)
      return `<div style="display:flex;flex-direction:column;gap:2px;min-width:88px;padding:4px 7px;border-radius:7px;` +
        `border:1px solid ${active ? color : 'rgba(216,210,192,0.18)'};background:${active ? 'rgba(255,255,255,0.10)' : 'rgba(10,8,6,0.35)'};` +
        `${active ? `box-shadow:0 0 10px ${color}66;` : ''}opacity:${down ? 0.45 : 1};">` +
        `<div style="display:flex;align-items:center;gap:5px;font-size:12px;color:#eee;letter-spacing:1px;white-space:nowrap;">` +
          `<span style="width:8px;height:8px;border-radius:50%;background:${color};flex:0 0 auto;"></span>` +
          `<b style="font-weight:bold;">${id === 'player' ? 'YOU' : this.nameOf(id).toUpperCase()}</b>` +
          (this.guarding.has(id) ? '<span>🛡</span>' : '') +
          (queued && this.phase === 'player-turn' ? `<span style="color:${color};">✓</span>` : '') +
          (down ? '<span style="color:#e0504a;">KO</span>' : '') +
        `</div>` +
        `<div style="font-size:11px;color:#d8d2c0;font-variant-numeric:tabular-nums;">${hp}/${max}${ep !== null && maxEp ? ` · ${ep} EP` : ''}${status ? ` ${status}` : ''}</div>` +
        `<div style="height:4px;background:rgba(216,210,192,0.15);border-radius:2px;overflow:hidden;">` +
          `<div style="height:100%;width:${pct}%;background:${bar};transition:width 0.45s ease;"></div></div>` +
      `</div>`
    }).join('')
    if (this.overlayHPText) {
      const id = this.activeNpcId
      const enemyStatus = id ? this.enemyStatus.get(id)?.describe() ?? '' : ''
      this.overlayHPText.textContent = id
        ? `${id}  ${this.enemyStatsRevealed ? `${this.clusterHPs.get(id) ?? 0}/${this.enemyMaxHP.get(id) ?? '?'} HP` : 'HP ???'}${enemyStatus ? ' ' + enemyStatus : ''}`
        : ''
    }
  }

  /** Kept for older call sites: HP changes simply refresh the party panel. */
  private animatePlayerHPTo(_target: number): void {
    this.renderPartyPanel()
  }

  /** Floating combat text above a combatant (damage, MISS, KO, GUARD…). */
  private popup(id: string, text: string, color: string): void {
    const cam = this.cameraManager?.getCamera()
    const feet = this.feetOf(id)
    if (!cam || !feet || !this.popupLayer) return
    const p = feet.add(new THREE.Vector3(0, 1.9, 0)).project(cam)
    if (p.z > 1) return
    const el = document.createElement('div')
    el.textContent = text
    el.style.cssText =
      `position:absolute;left:${(p.x * 0.5 + 0.5) * 100}%;top:${(-p.y * 0.5 + 0.5) * 100}%;transform:translate(-50%,-50%);` +
      `color:${color};font-size:clamp(20px,4.2vw,32px);font-weight:900;letter-spacing:1px;white-space:nowrap;` +
      '-webkit-text-stroke:1.5px rgba(12,6,4,0.95);paint-order:stroke fill;' +
      'text-shadow:0 3px 8px rgba(10,8,6,0.95),0 0 3px rgba(10,8,6,0.95);pointer-events:none;' +
      'animation:battle-popup 0.75s cubic-bezier(0.2,0.8,0.3,1) forwards;'
    this.popupLayer.appendChild(el)
    window.setTimeout(() => el.remove(), 800)
  }

  /** HP lost: red number. */
  private popupDamage(id: string, amount: number): void {
    this.popup(id, `-${amount}`, '#ff3b3b')
  }

  /** HP gained: green number. */
  private popupHeal(id: string, amount: number): void {
    this.popup(id, `+${amount}`, '#3dff6e')
  }

  /** Short centred banner (initiative, macro name). */
  private flashBanner(text: string): void {
    if (!this.bannerEl) return
    this.bannerEl.textContent = text
    this.bannerEl.style.animation = 'none'
    void this.bannerEl.offsetWidth
    this.bannerEl.style.animation = 'battle-banner 1.4s ease-out forwards'
  }

  private renderBattleOverlay(): void {
    if (!this.overlayRoot || !this.overlayPanel || !this.overlayTopBox) return

    this.applyOverlayLayout()

    this.overlayRoot.style.display = 'block'
    this.overlayTopBox.style.display = 'block'
    this.overlayPanel.style.display = 'block'
    if (this.overlayPrompt) this.overlayPrompt.style.display = 'none'

    const npc = this.activeNpcId ? this.npcSystem.getNPC(this.activeNpcId) : null
    if (this.overlayTitle) {
      const member = this.currentMemberId()
      const who = this.actingId ? `${this.nameOf(this.actingId)} ▸ ` : member && this.partyIds.length > 1 ? `${this.nameOf(member)} ▸ ` : ''
      const roundTag = this.round > 0 ? `R${this.round} · ` : ''
      if (this.clusterNpcIds.length > 1) {
        const choosing = this.selectStep === 'target' && this.targetMode === 'enemy'
        this.overlayTitle.textContent = npc
          ? `${roundTag}${who}${choosing ? '◀ ' : ''}${npc.id}${choosing ? ' ▶' : ''}  [${this.selectedClusterIndex + 1}/${this.clusterNpcIds.length}]`
          : 'Battle'
      } else {
        this.overlayTitle.textContent = npc ? `${roundTag}${who}${npc.id}` : 'Battle'
      }
    }

    if (this.overlayHP) this.renderPartyPanel()
    if (this.overlayStatus) {
      // While an Auto mode loops, the status line says so (cancel: L / B / right click)
      const looping = !!this.autoMode && this.phase !== 'ended'
      this.overlayStatus.textContent = looping
        ? `🔁 AUTO · ${this.autoLabel(this.autoMode!)}`
        : this.planning && this.phase === 'player-turn' ? `✎ Set-Actions — ${this.commandPrompt()}` : this.statusText
      this.overlayStatus.style.animation = looping ? 'battle-auto-pulse 1.2s ease-in-out infinite' : 'none'
    }

    // Touch targets are picked from the target row (chips) — drop any legacy nav strip.
    document.getElementById('battle-cluster-nav')?.remove()

    if (!this.overlayChoices) return
    this.overlayChoices.innerHTML = ''

    if (this.phase === 'ended') {
      // Bare "continue" glyph (no control legend) — tappable on touch.
      const cont = document.createElement('div')
      cont.textContent = '▶'
      cont.style.cssText = 'color:#ffd866;font-size:18px;padding-top:8px;text-shadow:0 0 12px rgba(0,0,0,0.85);'
      if (this.inputMode === 'touch') {
        cont.style.pointerEvents = 'auto'
        cont.style.cursor = 'pointer'
        cont.style.padding = '12px 24px'
        cont.style.touchAction = 'manipulation'
        cont.addEventListener('touchend', (e) => {
          e.preventDefault()
          e.stopPropagation()
          this.leaveBattle(true)
        })
      }
      this.overlayChoices.appendChild(cont)
      return
    }

    if (this.phase === 'resolving') return

    if (this.autoMenu === 'root') {
      this.renderAutoRow()
      return
    }
    if (this.autoMenu === 'macros') {
      this.renderMacroRow()
      return
    }
    // Looping: no command bar (the status line names the mode)
    if (this.autoMode) return

    if (this.selectStep === 'target') {
      this.renderTargetRow()
      return
    }

    this.menuActions.forEach((def, index) => {
      const item = document.createElement('button')
      item.type = 'button'
      const highlighted = index === this.highlightedActionIndex
      const itemColor = this.getActionColor(def.id, highlighted)
      const bindingLabel = this.getActionBindingLabel(def.id)
      item.style.cssText =
        `position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;` +
        `width:clamp(46px,13vw,60px);height:clamp(46px,13vw,60px);flex:0 0 auto;` +
        `color:${itemColor};border:1px solid ${itemColor};border-radius:8px;` +
        `background:${highlighted ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.45)'};` +
        `box-shadow:${highlighted ? `0 0 12px ${itemColor}` : 'none'};` +
        `cursor:pointer;transition:background 0.15s,box-shadow 0.15s;pointer-events:auto;touch-action:manipulation;` +
        `outline:none;appearance:none;-webkit-appearance:none;box-sizing:border-box;`
      item.innerHTML =
        `<span style="font-size:16px;line-height:1;">${def.icon}</span>` +
        `<span style="font-size:10px;font-weight:bold;letter-spacing:1px;line-height:1;">${def.acronym}</span>` +
        (bindingLabel ? `<span style="position:absolute;top:2px;right:3px;font-size:8px;opacity:0.7;">${bindingLabel}</span>` : '')
      let lastActivateTime = 0
      const activate = (event: Event) => {
        event.preventDefault()
        event.stopPropagation()
        const now = performance.now()
        if (now - lastActivateTime < 120) return
        lastActivateTime = now
        if (this.inputMode !== 'touch') {
          this.highlightedActionIndex = index
        }
        this.handleDirectActionInput(def.id, this.inputMode === 'touch' ? 'touch' : 'mouse')
      }
      item.addEventListener('mouseenter', () => {
        this.highlightedActionIndex = index
        this.updateChoiceHighlight()
      })
      item.addEventListener('pointerdown', (event) => {
        if (this.inputMode === 'touch' || (event as PointerEvent).pointerType === 'touch') {
          event.preventDefault()
          event.stopPropagation()
        }
      })
      item.addEventListener('touchstart', (event) => {
        event.preventDefault()
        event.stopPropagation()
      }, { passive: false })
      item.addEventListener('pointerup', (event) => {
        if (this.inputMode === 'touch' || (event as PointerEvent).pointerType === 'touch') {
          activate(event)
        }
      })
      item.addEventListener('touchend', (event) => {
        activate(event)
      }, { passive: false })
      item.addEventListener('click', (event) => {
        if (this.inputMode === 'touch') {
          event.preventDefault()
          return
        }
        activate(event)
      })
      this.overlayChoices!.appendChild(item)
    })
  }

  /** Target step: one chip per enemy (or party member), then a Back chip (the opt-out). */
  private renderTargetRow(): void {
    if (!this.overlayChoices) return
    const ally = this.targetMode === 'ally'
    const slots: Array<string | null> = [...this.targetSlots, null]
    this.renderChipRow(slots.map((id, index) => {
      const highlighted = index === this.targetCursor
      if (!id) return { label: `${highlighted ? '▶ ' : ''}↩ Back`, color: highlighted ? '#ffffff' : '#bbbbbb', highlighted }
      const hp = Math.round(this.hpOf(id))
      const label = ally
        ? `${highlighted ? '▶ ' : ''}${id === 'player' ? 'You' : this.nameOf(id)} ${hp}/${this.maxHpOf(id)}${this.isDownId(id) ? ' KO' : ''}`
        : `${highlighted ? '▶ ' : ''}${id}${this.enemyStatsRevealed ? ` ${hp}/${this.maxHpOf(id)}` : ''}`
      const base = ally ? this.colorOf(id) : '#ff6b6b'
      return { label, color: highlighted ? '#ffffff' : base, border: base, highlighted }
    }), index => {
      this.targetCursor = index
      const id = this.targetSlots[index]
      if (id && !ally) {
        this.selectedClusterIndex = Math.max(0, this.clusterNpcIds.indexOf(id))
        this.updateBattleTarget()
      }
      this.confirmTarget(this.inputMode === 'touch' ? 'touch' : 'mouse')
    })
  }

  /** Macro picker: one chip per saved macro, then Back. */
  private renderMacroRow(): void {
    const macros = getMacros()
    const slots = [...macros.map((m, i) => ({ m, i })), null]
    this.renderChipRow(slots.map((entry, index) => {
      const highlighted = index === this.macroCursor
      if (!entry) return { label: `${highlighted ? '▶ ' : ''}↩ Back`, color: highlighted ? '#ffffff' : '#bbbbbb', highlighted }
      return { label: `${highlighted ? '▶ ' : ''}🎛 ${entry.m.name}`, color: highlighted ? '#fff1a8' : '#ffd866', highlighted }
    }), index => {
      this.macroCursor = index
      this.pickAutoMenu(index, this.inputMode === 'touch' ? 'touch' : 'mouse')
    })
  }

  /** Auto menu: the four modes, then Back. */
  private renderAutoRow(): void {
    const slots: Array<AutoMenuItem | null> = [...AUTO_MENU, null]
    const hasReplay = !!getReplayPlan()
    this.renderChipRow(slots.map((item, index) => {
      const highlighted = index === this.autoMenuCursor
      if (!item) return { label: `${highlighted ? '▶ ' : ''}↩ Back`, color: highlighted ? '#ffffff' : '#bbbbbb', highlighted }
      const base = item === 'replay' && !hasReplay ? '#9a917e' : '#ffd866'
      return { label: `${highlighted ? '▶ ' : ''}${AUTO_MENU_LABEL[item]}`, color: highlighted ? '#fff1a8' : base, highlighted }
    }), index => {
      this.autoMenuCursor = index
      this.pickAutoMenu(index, this.inputMode === 'touch' ? 'touch' : 'mouse')
    })
  }

  private renderChipRow(chips: Array<{ label: string; color: string; border?: string; highlighted: boolean }>, onPick: (index: number) => void): void {
    if (!this.overlayChoices) return
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;gap:6px;max-width:min(560px,calc(100vw - 24px));'
    chips.forEach((c, index) => {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.textContent = c.label
      const border = c.border ?? c.color
      chip.style.cssText =
        `min-height:44px;padding:6px 12px;border-radius:8px;font-family:inherit;font-size:13px;font-weight:bold;` +
        `color:${c.color};border:1px solid ${border};background:${c.highlighted ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.45)'};` +
        `box-shadow:${c.highlighted ? `0 0 12px ${border}` : 'none'};pointer-events:auto;touch-action:manipulation;cursor:pointer;`
      const pick = (ev: Event) => {
        ev.preventDefault()
        ev.stopPropagation()
        onPick(index)
      }
      chip.addEventListener('touchend', pick, { passive: false })
      chip.addEventListener('click', ev => { if (this.inputMode !== 'touch') pick(ev) })
      row.appendChild(chip)
    })
    this.overlayChoices.appendChild(row)
  }

  private updateChoiceHighlight(): void {
    if (!this.overlayChoices || this.selectStep === 'target') return
    const items = Array.from(this.overlayChoices.children)
    items.forEach((item, index) => {
      const el = item as HTMLElement
      const def = this.menuActions[index]
      if (!def) return
      const highlighted = index === this.highlightedActionIndex
      const newColor = this.getActionColor(def.id, highlighted)
      el.style.color = newColor
      el.style.borderColor = newColor
      el.style.background = highlighted ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.45)'
      el.style.boxShadow = highlighted ? `0 0 12px ${newColor}` : 'none'
    })
  }

  /** Only the highlighted action shows its key — everything runs through the universal confirm. */
  private getActionBindingLabel(actionId: BattleActionId): string {
    if (this.inputMode === 'touch') return ''
    const highlighted = this.menuActions[this.highlightedActionIndex]?.id === actionId
    if (!highlighted) return ''
    return this.inputMode === 'gamepad' ? 'A' : 'K'
  }

  private buildOverlayUI(): void {
    this.overlayRoot = document.createElement('div')
    this.overlayRoot.id = 'battle-overlay'
    this.overlayRoot.style.cssText =
      'position:fixed;inset:0;z-index:12100;pointer-events:none;display:none;font-family:"Courier New",monospace;'

    this.overlayPrompt = document.createElement('div')
    this.overlayPrompt.style.cssText =
      'position:absolute;bottom:168px;left:50%;transform:translateX(-50%);' +
      'background:rgba(36,8,4,0.7);border:1px solid rgba(255,143,107,0.45);' +
      'color:#fff2e8;padding:10px 18px;border-radius:8px;font-size:14px;letter-spacing:1px;display:none;'
    this.overlayRoot.appendChild(this.overlayPrompt)

    // Top box — battle title, HP bars, status text (centred at top of viewport)
    this.overlayTopBox = document.createElement('div')
    this.overlayTopBox.id = 'battle-top-box'
    this.overlayTopBox.style.cssText =
      'position:absolute;top:0;left:0;right:0;' +
      'background:linear-gradient(to bottom,rgba(24,6,4,0.94),rgba(52,12,8,0.72) 72%,transparent);' +
      'padding:28px 32px 24px;display:none;pointer-events:none;text-align:center;'
    this.overlayRoot.appendChild(this.overlayTopBox)

    this.overlayTitle = document.createElement('div')
    this.overlayTitle.style.cssText = 'color:#ff8f6b;font-size:18px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;margin-bottom:8px;'
    this.overlayTopBox.appendChild(this.overlayTitle)

    this.overlayHP = document.createElement('div')
    this.overlayHP.style.cssText = 'margin-bottom:10px;'
    this.overlayTopBox.appendChild(this.overlayHP)

    // Party rows (one per member) + the focused enemy line.
    this.partyPanel = document.createElement('div')
    this.partyPanel.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin:0 auto 6px;max-width:min(620px,calc(100vw - 24px));'
    this.overlayHP.appendChild(this.partyPanel)

    this.overlayHPText = document.createElement('div')
    this.overlayHPText.style.cssText = 'color:#ffd9c7;font-size:13px;letter-spacing:1px;margin-bottom:4px;'
    this.overlayHP.appendChild(this.overlayHPText)

    const style = document.createElement('style')
    style.textContent =
      '@keyframes battle-popup{0%{opacity:0;transform:translate(-50%,-30%) scale(0.6)}8%{opacity:1;transform:translate(-50%,-50%) scale(1.35)}20%{transform:translate(-50%,-55%) scale(1)}70%{opacity:1;transform:translate(-50%,-90%) scale(1)}100%{opacity:0;transform:translate(-50%,-150%) scale(0.95)}}' +
      '@keyframes battle-banner{0%{opacity:0;transform:translate(-50%,-50%) scale(0.85)}15%{opacity:1;transform:translate(-50%,-50%) scale(1)}75%{opacity:1}100%{opacity:0;transform:translate(-50%,-60%) scale(1)}}' +
      '@keyframes battle-auto-pulse{0%,100%{text-shadow:0 0 0 rgba(255,216,102,0)}50%{text-shadow:0 0 12px rgba(255,216,102,0.95)}}'
    document.head.appendChild(style)

    this.popupLayer = document.createElement('div')
    this.popupLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;'
    this.overlayRoot.appendChild(this.popupLayer)

    this.bannerEl = document.createElement('div')
    this.bannerEl.style.cssText =
      'position:absolute;left:50%;top:42%;transform:translate(-50%,-50%);opacity:0;pointer-events:none;' +
      'color:#ffd866;font-size:clamp(22px,5vw,40px);font-weight:bold;letter-spacing:3px;white-space:nowrap;' +
      'text-shadow:0 2px 14px rgba(10,8,6,0.95);'
    this.overlayRoot.appendChild(this.bannerEl)

    this.overlayStatus = document.createElement('div')
    this.overlayStatus.style.cssText = 'color:#fff7f1;font-size:18px;line-height:1.45;max-width:760px;margin:0 auto;'
    this.overlayTopBox.appendChild(this.overlayStatus)

    // Bottom panel — action choices only
    this.overlayPanel = document.createElement('div')
    this.overlayPanel.style.cssText =
      'position:absolute;bottom:0;left:0;right:0;padding:28px 32px 34px;display:none;pointer-events:auto;' +
      'background:linear-gradient(to top,rgba(24,6,4,0.94),rgba(52,12,8,0.72) 72%,transparent);'
    this.overlayRoot.appendChild(this.overlayPanel)

    this.overlayChoices = document.createElement('div')
    this.overlayChoices.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-width:360px;'
    this.overlayPanel.appendChild(this.overlayChoices)

    // AUTO badge — toggles Auto battle (repeats the last macro every round).

    document.body.appendChild(this.overlayRoot)
    this.applyOverlayLayout()
  }

  public getActionCount(): number {
    return this.menuActions.length
  }

  public setHighlightedActionIndex(index: number): void {
    this.highlightedActionIndex = Math.max(0, Math.min(index, this.menuActions.length - 1))
    this.updateChoiceHighlight()
  }

  private getEngagePromptText(_npcId: string): string {
    switch (this.inputMode) {
      case 'touch':
        return 'FIGHT'
      case 'gamepad':
        return 'B. FIGHT'
      default:
        return 'L. FIGHT'
    }
  }

  private getPromptAccentColor(): string {
    return '#ff6b6b'
  }

  private getActionColor(actionId: BattleActionId, highlighted: boolean): string {
    switch (actionId) {
      case 'macro':
        return highlighted ? '#ffe9c4' : '#f0b46b'
      case 'attack':
        return highlighted ? '#ff9d9d' : '#ff6b6b'
      case 'ability':
        return highlighted ? '#ffe3a8' : '#ffc857'
      case 'guard':
        return highlighted ? '#baffc9' : '#7CFC98'
      case 'item':
        return highlighted ? '#a9d8ff' : '#66b7ff'
      case 'escape':
        return highlighted ? '#fff1a8' : '#ffd866'
      case 'talk':
        return highlighted ? '#e2d1ff' : '#c9a9ff'
    }
  }

  private applyOverlayLayout(): void {
    if (!this.overlayPrompt || !this.overlayPanel || !this.overlayTopBox || !this.overlayStatus || !this.overlayChoices) return

    const promptColor = this.getPromptAccentColor()

    if (this.inputMode === 'touch') {
      this.overlayPrompt.style.cssText =
        'position:absolute;left:16px;bottom:calc(56px + env(safe-area-inset-bottom, 0px));transform:none;' +
        `color:${promptColor};font-size:18px;letter-spacing:2px;display:none;text-align:left;` +
        'background:transparent;border:none;padding:10px 18px;' +
        'text-shadow:0 2px 18px rgba(0,0,0,0.95);pointer-events:auto;cursor:pointer;' +
        'max-width:calc(50vw - 28px);line-height:1.1;white-space:normal;touch-action:manipulation;'

      this.overlayTopBox.style.cssText =
        'position:absolute;top:0;left:0;right:0;' +
        'background:linear-gradient(to bottom,rgba(24,6,4,0.94),rgba(52,12,8,0.72) 72%,transparent);' +
        'padding:env(safe-area-inset-top,12px) 20px 20px;display:none;pointer-events:none;text-align:center;'

      this.overlayPanel.style.cssText =
        'position:absolute;left:16px;right:16px;bottom:calc(48px + env(safe-area-inset-bottom, 0px));' +
        'padding:0;display:none;pointer-events:auto;background:transparent;'

      this.overlayStatus.style.cssText =
        'color:#fff7f1;font-size:18px;line-height:1.45;max-width:none;text-shadow:0 0 16px rgba(0,0,0,0.92);margin:0 auto;'

      this.overlayChoices.style.cssText = 'display:flex;flex-direction:row;justify-content:center;align-items:center;gap:8px;flex-wrap:nowrap;pointer-events:auto;'
    } else {
      this.overlayPrompt.style.cssText =
        'position:absolute;left:20px;bottom:28px;transform:none;' +
        `color:${promptColor};font-size:18px;letter-spacing:2px;display:none;text-align:left;` +
        'background:transparent;border:none;padding:0;text-shadow:0 2px 18px rgba(0,0,0,0.95);pointer-events:none;white-space:nowrap;'

      this.overlayTopBox.style.cssText =
        'position:absolute;top:0;left:0;right:0;' +
        'background:linear-gradient(to bottom,rgba(24,6,4,0.94),rgba(52,12,8,0.72) 72%,transparent);' +
        'padding:28px 32px 24px;display:none;pointer-events:none;text-align:center;'

      this.overlayPanel.style.cssText =
        'position:absolute;bottom:0;left:0;right:0;padding:28px 32px 34px;display:none;pointer-events:auto;' +
        'background:linear-gradient(to top,rgba(24,6,4,0.94),rgba(52,12,8,0.72) 72%,transparent);'

      this.overlayStatus.style.cssText = 'color:#fff7f1;font-size:18px;line-height:1.45;max-width:760px;margin:0 auto;'
      this.overlayChoices.style.cssText = 'display:flex;flex-direction:row;justify-content:center;align-items:center;gap:8px;flex-wrap:nowrap;pointer-events:auto;'
    }
  }

  private showPromptOverlay(text: string): void {
    if (!this.overlayRoot || !this.overlayPrompt) return
    this.applyOverlayLayout()
    this.overlayRoot.style.display = 'block'
    this.overlayPrompt.style.display = 'block'
    this.overlayPrompt.textContent = text
    this.promptVisible = true

    // Touch mode: make prompt a clickable text bar that starts battle directly
    if (this.inputMode === 'touch') {
      this.overlayPrompt.style.pointerEvents = 'auto'
      this.overlayPrompt.style.cursor = 'pointer'
      this.overlayPrompt.style.touchAction = 'manipulation'
      this.overlayPrompt.ontouchend = (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (this.nearestBattleNpc && !this.isActive) {
          this.handleAttackButton()
        }
      }
      this.overlayPrompt.onclick = (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (this.nearestBattleNpc && !this.isActive) {
          this.handleAttackButton()
        }
      }
    } else {
      this.overlayPrompt.style.pointerEvents = 'none'
      this.overlayPrompt.ontouchend = null
      this.overlayPrompt.onclick = null
    }
  }

  private hidePromptOverlay(): void {
    if (this.overlayPrompt) this.overlayPrompt.style.display = 'none'
    if (this.overlayRoot && !this.isActive) this.overlayRoot.style.display = 'none'
    this.promptVisible = false
  }

  private hideBattleOverlay(): void {
    if (this.overlayTopBox) this.overlayTopBox.style.display = 'none'
    if (this.overlayPanel) this.overlayPanel.style.display = 'none'
    if (this.overlayRoot) this.overlayRoot.style.display = 'none'
  }

  private clearPromptState(): void {
    this.nearestBattleNpc = null
    this.hidePromptOverlay()
  }

  // ── Game Over presentation ───────────────────────────────────────────────────────

  private startGameOverSequence(): void {
    if (this.gameOverActive || !this.cameraManager || !this.playerController) return
    this.gameOverActive = true
    this.hideBattleOverlay()
    this.soundSystem?.endBattleMusic('defeat')
    this.endTunePlayed = true
    this.attackSequencePlaying = false
    this.battleToken++

    try { this.charAnimSystem.crossfadeTo('player', 'death', 0.2) } catch (_) {}

    // Take manual control of the battle camera — stop the shot queue so it can't fight our spin.
    this.cameraManager.getBattleCameraController().stop()
    const camera = this.cameraManager.getCamera()
    const center = this.playerController.getPosition().clone().add(new THREE.Vector3(0, 1.2, 0))
    const radius = 4.5
    const startAngle = Math.atan2(camera.position.x - center.x, camera.position.z - center.z)
    const spinSpeed = 0.35 // rad/sec — slow, deliberate
    const spinDuration = 3200 // ms
    const startedAt = performance.now()

    const overlay = this.createGameOverOverlay()

    const spin = (now: number) => {
      const elapsed = now - startedAt
      const angle = startAngle + spinSpeed * (elapsed / 1000)
      camera.position.set(
        center.x + Math.sin(angle) * radius,
        center.y + 1.6,
        center.z + Math.cos(angle) * radius,
      )
      camera.lookAt(center)
      if (elapsed < spinDuration) {
        this.gameOverSpinHandle = requestAnimationFrame(spin)
      } else {
        this.gameOverSpinHandle = null
        this.showGameOverText(overlay)
      }
    }
    this.gameOverSpinHandle = requestAnimationFrame(spin)
  }

  private createGameOverOverlay(): HTMLDivElement {
    const overlay = document.createElement('div')
    overlay.id = 'battle-gameover-overlay'
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:12300;background:#ffffff;opacity:0;pointer-events:none;' +
      'transition:opacity 0.65s ease;font-family:"Courier New",monospace;'
    overlay.addEventListener('click', () => this.restartGame())
    overlay.addEventListener('touchend', (e) => { e.preventDefault(); this.restartGame() })
    document.body.appendChild(overlay)
    this.gameOverOverlay = overlay
    return overlay
  }

  private showGameOverText(overlay: HTMLDivElement): void {
    overlay.style.opacity = '1'
    window.setTimeout(() => {
      overlay.innerHTML =
        `<div style="font-family:${FONTS.script};font-weight:bold;` +
          'font-size:clamp(64px,19vw,240px);color:#000;text-align:center;line-height:1;">GAME OVER</div>' +
        '<div style="margin-top:18px;font-size:clamp(14px,2.4vw,22px);color:#000;letter-spacing:2px;">Press to restart</div>'
      overlay.style.cssText += 'display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:auto;cursor:pointer;'
    }, 650)
  }

  private restartGame(): void {
    window.location.reload()
  }
}