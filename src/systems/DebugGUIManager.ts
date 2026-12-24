import { GUI } from 'three/examples/jsm/libs/lil-gui.module.min.js'
import * as THREE from 'three'
import { SCENE_LIGHT_UNIFORMS } from './SceneLighting'
import { logger, LogModule } from './Logger'
import { SHOT_PARAMS, SHOT_PARAMS_MOBILE, type BattleShotType } from './BattleCameraController'
import type { BattleAnimSync } from './BattleAnimSync'
import type { CollisionSystem } from './CollisionSystem'
import type { WaterSystem } from './WaterSystem'

export interface SystemReferences {
  scene: THREE.Scene
  camera: THREE.Camera
  renderer: THREE.WebGLRenderer
  cameraManager?: any
  playerController?: any
  battleSystem?: any
  battleAnimSync?: BattleAnimSync
  sky?: any
  skyConfig?: any
  // Extended refs for full debug GUI
  ambientLight?: THREE.AmbientLight
  keyLight?: THREE.DirectionalLight
  fillLight?: THREE.DirectionalLight
  retroPostProcessing?: any
  landSystem?: any
  npcSystem?: any
  collisionSystem?: CollisionSystem
  spawnSystem?: any
  potionScatterSystem?: any
  waterSystem?: WaterSystem
  updateSunPosition?: () => void
  sunCycle?: { frozen: boolean, speed: number }
  /** Show/hide grid, axes and camera-frustum helpers. */
  setHelpersVisible?: (visible: boolean) => void
  /** Leave debug mode (same as pressing the toggle hotkey). */
  disableDebug?: () => void
}

// ============================================================================
// EDITOR REGISTRY — extend the editor without touching this file
// ============================================================================

export type DockEdge = 'left' | 'right' | 'top' | 'bottom'

export interface EditorSectionDef {
  /** Stable id (used for de-duplication). */
  id: string
  /** Adds one or more folders/controllers to the panel's GUI. Called lazily on first open. */
  build: (gui: GUI, systems: SystemReferences) => void
}

export interface EditorPanelDef {
  id: string
  label: string
  icon: string
  dock: DockEdge
  sections: EditorSectionDef[]
}

const externalPanels: EditorPanelDef[] = []
const externalSections: Array<{ panelId: string, section: EditorSectionDef }> = []
let activeEditor: DebugGUIManager | null = null

/**
 * Register a whole new editor panel (tab on one of the screen borders).
 * Safe to call at any time — if the editor is open the tab appears immediately.
 */
export function registerEditorPanel(def: EditorPanelDef): void {
  const i = externalPanels.findIndex(p => p.id === def.id)
  if (i >= 0) externalPanels[i] = def
  else externalPanels.push(def)
  activeEditor?.addPanel(def)
}

/**
 * Add a section to an existing panel (built-in ids: environment, collision, rendering,
 * player, camera, npcs, battle, items, diagnostics, session).
 */
export function registerEditorSection(panelId: string, section: EditorSectionDef): void {
  if (!externalSections.some(s => s.panelId === panelId && s.section.id === section.id)) {
    externalSections.push({ panelId, section })
  }
  activeEditor?.addSection(panelId, section)
}

/** Standard "📋 Print config to console" button for any editor folder. */
export function addEditorPrintButton(folder: GUI, label: string, getData: () => unknown): void {
  folder.add(
    { print: () => console.log(`\uD83D\uDCCB [${label}]`, JSON.parse(JSON.stringify(getData()))) },
    'print'
  ).name('\uD83D\uDCCB Print config to console')
}

interface PanelRuntime {
  def: EditorPanelDef
  tab: HTMLElement
  root: HTMLElement
  body: HTMLElement
  nav: HTMLElement
  search: HTMLInputElement
  gui: GUI
  built: boolean
  /** Section folder title currently soloed, or null for "all". */
  solo: string | null
}

interface EditorLayoutState {
  open: Partial<Record<DockEdge, string | null>>
  solo: Record<string, string | null>
}

const LAYOUT_STORAGE_KEY = 'island-crisis.debugEditor.layout.v1'
const STRIP = 26 // px — thickness of each border strip

const THEME = {
  strip: 'rgba(12, 14, 26, 0.92)',
  panel: 'rgba(18, 20, 34, 0.97)',
  border: '#2c3150',
  text: '#c9d1e8',
  dim: '#7d86a8',
  accent: '#58a6ff',
  accentBg: 'rgba(88, 166, 255, 0.16)',
}

/**
 * Debug Editor — border-docked, expandable panels with nested categories.
 *
 *   ┌──────────── top: Gameplay (Battle, Items & Spawns) ─────────────┐
 *   │ left: World          │                       │ right: Actors     │
 *   │  Environment         │        viewport       │  Player           │
 *   │  Collision           │                       │  Camera           │
 *   │  Rendering           │                       │  NPCs             │
 *   └──────────── bottom: Tools (Diagnostics, Session) ───────────────┘
 *
 * Hierarchy: border tab → panel → section chip → folder → sub-folder.
 * Panels build lazily on first open; layout (open tabs, soloed section) persists
 * in localStorage. New systems add UI through registerEditorPanel / registerEditorSection.
 */
export class DebugGUIManager {
  private container: HTMLElement
  private systems: SystemReferences
  private root: HTMLElement | null = null
  private strips: Partial<Record<DockEdge, HTMLElement>> = {}
  private stripTabs: Partial<Record<DockEdge, HTMLElement>> = {}
  private panels = new Map<string, PanelRuntime>()
  private openByEdge: Partial<Record<DockEdge, string | null>> = {}
  private intervals: number[] = []
  private layout: EditorLayoutState = { open: {}, solo: {} }

  constructor(container: HTMLElement, systems: SystemReferences) {
    this.container = container
    this.systems = systems
  }

  // ==========================================================================
  // INITIALIZATION
  // ==========================================================================

  public initialize(): void {
    this.layout = this.loadLayout()
    this.buildChrome()

    for (const def of this.getBuiltInPanels()) this.addPanel(def)
    for (const def of externalPanels) this.addPanel(def)
    for (const { panelId, section } of externalSections) this.addSection(panelId, section)

    // Restore previously open panels
    for (const edge of ['left', 'right', 'top', 'bottom'] as DockEdge[]) {
      const id = this.layout.open[edge]
      if (id && this.panels.has(id)) this.openPanel(id)
    }

    activeEditor = this
    logger.info(LogModule.SYSTEM, `Debug editor initialized with ${this.panels.size} panels`)
  }

  private getBuiltInPanels(): EditorPanelDef[] {
    const s = (id: string, build: (gui: GUI) => void): EditorSectionDef => ({ id, build })
    return [
      // ── LEFT · World ─────────────────────────────────────────────────────
      {
        id: 'environment', label: 'Environment', icon: '\uD83C\uDF0D', dock: 'left', sections: [
          s('world-lighting', g => this.setupWorldLightingControls(g)),
          s('spotlight',      g => this.setupSpotlightControls(g)),
          s('water',          g => this.setupWaterControls(g)),
        ],
      },
      {
        id: 'collision', label: 'Collision', icon: '\uD83E\uDDF1', dock: 'left', sections: [
          s('collision', g => this.setupCollisionControls(g)),
        ],
      },
      {
        id: 'rendering', label: 'Rendering', icon: '\uD83C\uDFA8', dock: 'left', sections: [
          s('post-fx',   g => this.setupPostFXControls(g)),
          s('materials', g => this.setupMaterialControls(g)),
        ],
      },
      // ── RIGHT · Actors ───────────────────────────────────────────────────
      {
        id: 'player', label: 'Player', icon: '\uD83E\uDDCD', dock: 'right', sections: [
          s('movement',   g => this.setupMovementControls(g)),
          s('physics',    g => this.setupPhysicsControls(g)),
          s('locomotion', g => this.setupLocomotionControls(g)),
          s('shader',     g => this.setupCharacterShaderControls(g)),
        ],
      },
      {
        id: 'camera', label: 'Camera', icon: '\uD83D\uDCF7', dock: 'right', sections: [
          s('camera',          g => this.setupCameraControls(g)),
          s('dialogue-camera', g => this.setupDialogueCameraControls(g)),
        ],
      },
      {
        id: 'npcs', label: 'NPCs', icon: '\uD83E\uDDD1', dock: 'right', sections: [
          s('npc-shader', g => this.setupNPCShaderControls(g)),
        ],
      },
      // ── TOP · Gameplay ───────────────────────────────────────────────────
      {
        id: 'battle', label: 'Battle', icon: '\u2694\uFE0F', dock: 'top', sections: [
          s('battle-camera', g => this.setupBattleCameraControls(g)),
          s('victory',       g => this.setupVictoryControls(g)),
          s('enemy-intel',   g => this.setupEnemyIntelControls(g)),
        ],
      },
      {
        id: 'items', label: 'Items & Spawns', icon: '\uD83C\uDF81', dock: 'top', sections: [
          s('spawns', g => this.setupSpawnSystemControls(g)),
        ],
      },
      // ── BOTTOM · Tools ───────────────────────────────────────────────────
      {
        id: 'diagnostics', label: 'Diagnostics', icon: '\uD83D\uDCCA', dock: 'bottom', sections: [
          s('diagnostics', g => this.setupDiagnosticsControls(g)),
        ],
      },
      {
        id: 'session', label: 'Session', icon: '\uD83D\uDCBE', dock: 'bottom', sections: [
          s('session', g => this.setupSessionControls(g)),
        ],
      },
    ]
  }

  // ==========================================================================
  // TAB: GENERAL
  // ==========================================================================

  private setupCameraControls(gui: GUI): void {
    if (!this.systems.cameraManager) return

    const folder = gui.addFolder('\uD83D\uDCF7 Camera')
    const cameraManager = this.systems.cameraManager
    const config = cameraManager.config || {}

    const modes = ['orbit', 'follow', 'firstPerson', 'topDown']
    folder.add({ mode: cameraManager.currentMode || 'follow' }, 'mode', modes)
      .name('Camera Mode')
      .onChange((value: string) => {
        if (cameraManager.setMode) cameraManager.setMode(value)
      })

    if (config.followDistance !== undefined) {
      folder.add(config, 'followDistance', 5, 50, 0.5).name('Distance')
        .onChange((v: number) => { if (cameraManager.setFollowDistance) cameraManager.setFollowDistance(v) })
    }
    if (config.followHeight !== undefined) {
      folder.add(config, 'followHeight', 2, 30, 0.5).name('Height')
        .onChange((v: number) => { if (cameraManager.setFollowHeight) cameraManager.setFollowHeight(v) })
    }
    if (config.rotationSpeed !== undefined) {
      folder.add(config, 'rotationSpeed', 0.1, 5, 0.1).name('Rotation Speed')
    }
    if (config.smoothing !== undefined) {
      folder.add(config, 'smoothing', 0, 0.3, 0.01).name('Smoothing')
    }
    if (this.systems.camera instanceof THREE.PerspectiveCamera) {
      folder.add(this.systems.camera, 'fov', 30, 120, 1).name('FOV')
        .onChange(() => { (this.systems.camera as THREE.PerspectiveCamera).updateProjectionMatrix() })
    }

    this.addPrintButton(folder, '\uD83D\uDCF7 Camera', () => ({
      mode: cameraManager.currentMode,
      followDistance: config.followDistance,
      followHeight: config.followHeight,
      rotationSpeed: config.rotationSpeed,
      smoothing: config.smoothing,
      fov: this.systems.camera instanceof THREE.PerspectiveCamera
        ? (this.systems.camera as THREE.PerspectiveCamera).fov : undefined,
    }))
    folder.close()
  }

  private setupMovementControls(gui: GUI): void {
    const player = this.systems.playerController
    if (!player) return
    const config = player.getConfig?.() ?? player.config
    if (!config) return

    const folder = gui.addFolder('\uD83C\uDFC3 Movement')
    const params = { walkSpeed: config.walkSpeed, runSpeed: config.runSpeed }

    folder.add(params, 'walkSpeed', 0.5, 10, 0.1).name('Walk Speed')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ walkSpeed: v }); else config.walkSpeed = v })
    folder.add(params, 'runSpeed', 1, 20, 0.5).name('Run Speed')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ runSpeed: v }); else config.runSpeed = v })

    this.addPrintButton(folder, '\uD83C\uDFC3 Movement', () => params)
    folder.close()
  }

  private setupPhysicsControls(gui: GUI): void {
    const player = this.systems.playerController
    if (!player) return
    const config = player.getConfig?.() ?? player.config
    if (!config) return

    const folder = gui.addFolder('\u26A1 Physics')
    const params = {
      jumpForce: config.jumpForce,
      gravity: config.gravity,
      friction: config.friction,
      airResistance: config.airResistance,
    }

    folder.add(params, 'jumpForce', 1, 30, 0.5).name('Jump Force')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ jumpForce: v }); else config.jumpForce = v })
    folder.add(params, 'gravity', 1, 60, 0.5).name('Gravity')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ gravity: v }); else config.gravity = v })
    folder.add(params, 'friction', 0, 1, 0.01).name('Friction')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ friction: v }); else config.friction = v })
    folder.add(params, 'airResistance', 0.8, 1, 0.001).name('Air Resistance')
      .onChange((v: number) => { if (player.updateConfig) player.updateConfig({ airResistance: v }); else config.airResistance = v })

    this.addPrintButton(folder, '\u26A1 Physics', () => params)
    folder.close()
  }

  private setupCollisionControls(gui: GUI): void {
    const cs = this.systems.collisionSystem
    const scene = this.systems.scene
    if (!cs || !scene) return

    const folder = gui.addFolder('🧱 Collision Debug')
    const state = { wireframes: false }

    folder.add(state, 'wireframes').name('Show Wireframes')
      .onChange((v: boolean) => {
        cs.toggleDebugWireframes(scene, v)
      })

    folder.add({ refresh: () => cs.refreshDebugWireframes() }, 'refresh').name('↻ Refresh Wireframes')

    const stats = cs.getPerformanceStats() as Record<string, unknown>
    folder.add({ log: () => {
      const s = cs.getPerformanceStats() as Record<string, unknown>
      console.table(s)
    } }, 'log').name('📊 Log Stats')

    folder.close()
  }

  private setupSpawnSystemControls(gui: GUI): void {
    const spawnSystem = this.systems.spawnSystem
    if (!spawnSystem) return

    const folder = gui.addFolder('🎁 Item Spawns')
    const state = { visualizer: false, heatmap: false, difficulty: 'normal' }

    folder.add(state, 'visualizer').name('Show Spawn Gizmos')
      .onChange((v: boolean) => spawnSystem.toggleVisualizer(v))
    folder.add(state, 'heatmap').name('Show Loot Heatmap')
      .onChange((v: boolean) => spawnSystem.toggleHeatmap(v))
    folder.add(state, 'difficulty', ['normal', 'hard']).name('Difficulty')
      .onChange((v: string) => spawnSystem.setDifficulty(v))

    folder.add({ log: () => spawnSystem.printAll() }, 'log').name('📋 List spawn points')
    folder.add({ log: () => spawnSystem.printValidation() }, 'log').name('⚠️ Validate spawn/loot data')
    folder.add({ reset: () => spawnSystem.resetAll() }, 'reset').name('↻ Reset all spawns')

    this.setupPotionScatterControls(folder)

    folder.close()
  }

  private setupPotionScatterControls(parent: GUI): void {
    const scatter = this.systems.potionScatterSystem
    if (!scatter) return

    const folder = parent.addFolder('🧪 Potion Scatter')
    const cfg = scatter.getConfig()
    const proxy = {
      count: cfg.count,
      radius: cfg.radius,
      minSpacing: cfg.minSpacing,
      respawnHours: cfg.respawnHours,
    }

    folder.add(proxy, 'count', 1, 100, 1).name('Count')
    folder.add(proxy, 'radius', 5, 200, 1).name('Radius')
    folder.add(proxy, 'minSpacing', 1, 20, 0.5).name('Min spacing')
    folder.add(proxy, 'respawnHours', 0.5, 72, 0.5).name('Respawn (hrs)')

    folder.add({ scatterNow: () => scatter.scatter({ ...proxy }) }, 'scatterNow').name('🧪 Scatter now')
    folder.add({ regenerate: () => scatter.regenerate() }, 'regenerate').name('↻ Regenerate (new seed)')
    folder.add({ clear: () => scatter.clear() }, 'clear').name('🧹 Clear scattered')
    folder.add({ log: () => scatter.printConfig() }, 'log').name('📋 Print config')

    folder.close()
  }

  // ==========================================================================
  // TAB: LIGHTING
  // ==========================================================================

  private setupWorldLightingControls(gui: GUI): void {
    const folder = gui.addFolder('\uD83C\uDF0D World Lighting')

    // ── Ambient ──────────────────────────────────────────────────────────
    if (this.systems.ambientLight) {
      const amb = this.systems.ambientLight
      const ambParams = { color: '#' + amb.color.getHexString(), intensity: amb.intensity }
      const ambFolder = folder.addFolder('Ambient')
      ambFolder.addColor(ambParams, 'color').name('Color')
        .onChange((v: string) => amb.color.set(v))
      ambFolder.add(ambParams, 'intensity', 0, 2, 0.01).name('Intensity')
        .onChange((v: number) => { amb.intensity = v })
      ambFolder.close()
    }

    // ── Sun / Key Light ──────────────────────────────────────────────────
    if (this.systems.keyLight) {
      const key = this.systems.keyLight
      const skyConfig = this.systems.skyConfig || {}
      const sunCycle = this.systems.sunCycle
      const sunParams = {
        elevation: skyConfig.elevation ?? 45,
        azimuth: skyConfig.azimuth ?? 180,
        castShadow: key.castShadow,
        shadowRadius: key.shadow.radius,
        shadowBias: key.shadow.bias,
        frozen: sunCycle ? sunCycle.frozen : true,
        cycleSpeed: sunCycle ? sunCycle.speed : 0.0001,
      }
      const sunFolder = folder.addFolder('\u2600\uFE0F Sun / Key Light')
      sunFolder.add(sunParams, 'elevation', -10, 90, 0.5).name('Elevation (\u00B0)')
        .onChange((v: number) => { skyConfig.elevation = v; this.systems.updateSunPosition?.() })
      sunFolder.add(sunParams, 'azimuth', 0, 360, 1).name('Azimuth (\u00B0)')
        .onChange((v: number) => { skyConfig.azimuth = v; this.systems.updateSunPosition?.() })
      if (sunCycle) {
        sunFolder.add(sunParams, 'frozen').name('⏸ Freeze Sun')
          .onChange((v: boolean) => { sunCycle.frozen = v })
        sunFolder.add(sunParams, 'cycleSpeed', 0.00001, 0.001, 0.00001).name('Cycle Speed')
          .onChange((v: number) => { sunCycle.speed = v })
      }
      sunFolder.add(sunParams, 'castShadow').name('Cast Shadow')
        .onChange((v: boolean) => { key.castShadow = v })
      sunFolder.add(sunParams, 'shadowRadius', 0, 10, 0.1).name('Shadow Radius')
        .onChange((v: number) => { key.shadow.radius = v })
      sunFolder.add(sunParams, 'shadowBias', -0.01, 0.01, 0.0001).name('Shadow Bias')
        .onChange((v: number) => { key.shadow.bias = v })
      this.addPrintButton(sunFolder, '\u2600\uFE0F Sun', () => sunParams)
      sunFolder.close()
    }

    // ── Fill Light ───────────────────────────────────────────────────────
    if (this.systems.fillLight) {
      const fl = this.systems.fillLight
      const fillParams = {
        color: '#' + fl.color.getHexString(),
        intensity: fl.intensity,
        posX: fl.position.x, posY: fl.position.y, posZ: fl.position.z,
      }
      const fillFolder = folder.addFolder('\uD83C\uDF19 Fill Light')
      fillFolder.addColor(fillParams, 'color').name('Color').onChange((v: string) => fl.color.set(v))
      fillFolder.add(fillParams, 'intensity', 0, 3, 0.01).name('Intensity').onChange((v: number) => { fl.intensity = v })
      fillFolder.add(fillParams, 'posX', -100, 100, 0.5).name('Pos X').onChange((v: number) => { fl.position.x = v })
      fillFolder.add(fillParams, 'posY', 0, 100, 0.5).name('Pos Y').onChange((v: number) => { fl.position.y = v })
      fillFolder.add(fillParams, 'posZ', -100, 100, 0.5).name('Pos Z').onChange((v: number) => { fl.position.z = v })
      this.addPrintButton(fillFolder, '\uD83C\uDF19 Fill Light', () => fillParams)
      fillFolder.close()
    }

    this.addPrintButton(folder, '\uD83C\uDF0D World Lighting', () => ({
      ambient: this.systems.ambientLight ? {
        color: '#' + this.systems.ambientLight.color.getHexString(),
        intensity: this.systems.ambientLight.intensity,
      } : null,
      keyLight: this.systems.keyLight ? {
        castShadow: this.systems.keyLight.castShadow,
        shadowRadius: this.systems.keyLight.shadow.radius,
        shadowBias: this.systems.keyLight.shadow.bias,
      } : null,
    }))
    folder.close()
  }

  private setupPostFXControls(gui: GUI): void {
    const retro = this.systems.retroPostProcessing
    if (!retro) return

    const folder = gui.addFolder('\uD83E\uDDEA Post FX')
    const retroConfig = retro.getConfig()
    const params = {
      dithering: retroConfig.ditheringEnabled ?? (retroConfig.ditherAmount > 0.0001),
      ditherAmount: Math.max(retroConfig.ditherAmount, 0.3),
      exposure: retroConfig.exposure,
      contrast: retroConfig.contrast,
      saturation: retroConfig.saturation,
      blackFloor: retroConfig.blackFloor,
      whiteCeiling: retroConfig.whiteCeiling,
      accentThreshold: retroConfig.accentThreshold,
      accentRadius: retroConfig.accentRadius,
    }

    folder.add(params, 'dithering').name('Dithering')
      .onChange((enabled: boolean) => {
        const current = retro.getConfig().ditherAmount
        if (current > 0.0001) params.ditherAmount = current
        retro.setDitheringEnabled(enabled)
        retro.setDitherAmount(enabled ? params.ditherAmount : 0)
      })

    const applyTone = () => retro.setTonalRange(params.blackFloor, params.whiteCeiling)
    const applyAccent = () => retro.setAccentDetection(params.accentThreshold, params.accentRadius)
    folder.add(params, 'exposure', 0.2, 2, 0.01).name('Exposure').onChange((v: number) => retro.setExposure(v))
    folder.add(params, 'contrast', 0.5, 2, 0.01).name('Contrast').onChange((v: number) => retro.setContrast(v))
    folder.add(params, 'saturation', 0, 2, 0.01).name('Saturation').onChange((v: number) => retro.setSaturation(v))
    folder.add(params, 'blackFloor', 0, 0.3, 0.005).name('Black Floor').onChange(applyTone)
    folder.add(params, 'whiteCeiling', 0.7, 1, 0.005).name('White Ceiling').onChange(applyTone)
    folder.add(params, 'accentThreshold', 0.02, 0.5, 0.01).name('Accent Threshold').onChange(applyAccent)
    folder.add(params, 'accentRadius', 1, 20, 0.5).name('Accent Radius (px)').onChange(applyAccent)

    this.addPrintButton(folder, '\uD83E\uDDEA Post FX', () => params)
    folder.close()

    this.setupAtmosphereControls(gui)
  }

  /** Aerial perspective: distance → neutral grey silhouettes (SCENE_LIGHT_UNIFORMS). */
  private setupAtmosphereControls(gui: GUI): void {
    const folder = gui.addFolder('\uD83C\uDF2B\uFE0F Atmosphere')
    const p = SCENE_LIGHT_UNIFORMS.uAerialParams.value
    const params = {
      near: p.x,
      far: p.y,
      keepSaturation: p.z,
      strength: p.w,
      haze: SCENE_LIGHT_UNIFORMS.uAerialHaze.value,
    }
    const apply = () => {
      p.set(params.near, Math.max(params.far, params.near + 1), params.keepSaturation, params.strength)
      SCENE_LIGHT_UNIFORMS.uAerialHaze.value = params.haze
    }
    folder.add(params, 'near', 0, 200, 1).name('Start (m)').onChange(apply)
    folder.add(params, 'far', 20, 800, 5).name('Full (m)').onChange(apply)
    folder.add(params, 'keepSaturation', 0, 1, 0.01).name('Colour kept').onChange(apply)
    folder.add(params, 'strength', 0, 1, 0.01).name('Grey strength').onChange(apply)
    folder.add(params, 'haze', 0, 1, 0.01).name('Haze').onChange(apply)
    this.addPrintButton(folder, '\uD83C\uDF2B\uFE0F Atmosphere', () => params)
    folder.close()
  }

  private setupSpotlightControls(gui: GUI): void {
    const cam = this.systems.cameraManager
    if (!cam) return

    const spotlight = cam.getPlayerSpotlight?.() ?? cam.playerSpotlight
    if (!spotlight) return

    const folder = gui.addFolder('\uD83D\uDD26 Player Spotlight')
    const RAD2DEG = 180 / Math.PI
    const DEG2RAD = Math.PI / 180
    const spotConfig = cam.getConfig?.()?.spotlight ?? {}
    let savedIntensity = spotConfig.intensity ?? spotlight.intensity

    const params = {
      visible: spotlight.visible,
      color: '#' + spotlight.color.getHexString(),
      intensity: spotConfig.intensity ?? spotlight.intensity,
      angle: spotlight.angle * RAD2DEG,
      penumbra: spotlight.penumbra,
      decay: spotlight.decay,
      distance: spotlight.distance,
      height: spotConfig.height ?? 40,
      offset: spotConfig.offset ?? 0,
      castShadow: spotlight.castShadow,
      shadowNear: spotlight.shadow.camera.near,
      shadowFar: spotlight.shadow.camera.far,
    }

    const landSystem = this.systems.landSystem

    folder.add(params, 'visible').name('Enabled')
      .onChange((v: boolean) => {
        const cfg = cam.getConfig?.()?.spotlight
        if (!cfg) { spotlight.visible = v; return }
        if (v) {
          cam.updateConfig({ spotlight: { ...cfg, intensity: savedIntensity } })
        } else {
          savedIntensity = cfg.intensity
          cam.updateConfig({ spotlight: { ...cfg, intensity: 0 } })
        }
      })
    folder.addColor(params, 'color').name('Color')
      .onChange((v: string) => { spotlight.color.set(v); landSystem?.setSpotlightColor?.(spotlight.color) })
    folder.add(params, 'intensity', 0, 20, 0.1).name('Intensity')
      .onChange((v: number) => {
        savedIntensity = v
        if (cam.updateConfig) cam.updateConfig({ spotlight: { ...(cam.getConfig?.()?.spotlight ?? {}), intensity: v } })
        else spotlight.intensity = v
        landSystem?.setSpotlightIntensity?.(v)
      })
    folder.add(params, 'angle', 1, 90, 0.5).name('Cone Angle (\u00B0)')
      .onChange((v: number) => { spotlight.angle = v * DEG2RAD; landSystem?.setSpotlightAngle?.(v * DEG2RAD) })
    folder.add(params, 'penumbra', 0, 1, 0.01).name('Penumbra')
      .onChange((v: number) => { spotlight.penumbra = v; landSystem?.setSpotlightPenumbra?.(v) })
    folder.add(params, 'decay', 0, 5, 0.1).name('Decay')
      .onChange((v: number) => { spotlight.decay = v })
    folder.add(params, 'distance', 0, 200, 1).name('Distance')
      .onChange((v: number) => { spotlight.distance = v; landSystem?.setSpotlightDistance?.(v) })
    folder.add(params, 'height', 0, 100, 0.5).name('Height Above Player')
      .onChange((v: number) => { if (cam.updateConfig) cam.updateConfig({ spotlight: { ...(cam.getConfig?.()?.spotlight ?? {}), height: v } }) })
    folder.add(params, 'offset', -20, 20, 0.5).name('Camera Offset')
      .onChange((v: number) => { if (cam.updateConfig) cam.updateConfig({ spotlight: { ...(cam.getConfig?.()?.spotlight ?? {}), offset: v } }) })
    folder.add(params, 'castShadow').name('Cast Shadow')
      .onChange((v: boolean) => { spotlight.castShadow = v })
    folder.add(params, 'shadowNear', 0.1, 50, 0.1).name('Shadow Near')
      .onChange((v: number) => { spotlight.shadow.camera.near = v; spotlight.shadow.camera.updateProjectionMatrix() })
    folder.add(params, 'shadowFar', 10, 500, 1).name('Shadow Far')
      .onChange((v: number) => { spotlight.shadow.camera.far = v; spotlight.shadow.camera.updateProjectionMatrix() })

    this.addPrintButton(folder, '\uD83D\uDD26 Spotlight', () => params)
    folder.close()
  }

  // ==========================================================================
  // TAB: CHARACTERS
  // ==========================================================================

  /**
   * Player character toon shader controls.
   * Collects all ShaderMaterials from the player mesh.
   */
  private setupCharacterShaderControls(gui: GUI): void {
    const player = this.systems.playerController
    if (!player) return

    // Deferred — player mesh may not be ready yet
    const build = () => {
      const playerMesh = player.getMesh?.()
      if (!playerMesh) return

      const shaderMaterials: THREE.ShaderMaterial[] = []
      playerMesh.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) {
          const mat = (child as THREE.Mesh).material
          if (mat && (mat as THREE.ShaderMaterial).isShaderMaterial) {
            shaderMaterials.push(mat as THREE.ShaderMaterial)
          }
        }
      })
      if (shaderMaterials.length === 0) return

      const ref = shaderMaterials[0].uniforms
      this.addToonShaderFolder(gui, '\uD83C\uDFA8 Player Shader', shaderMaterials, ref)
    }

    if (player.ready) {
      player.ready.then(build)
    } else {
      build()
    }
  }

  /**
   * NPC toon shader controls.
   * Finds ShaderMaterials on NPC meshes in the scene.
   */
  private setupNPCShaderControls(gui: GUI): void {
    const scene = this.systems.scene
    if (!scene) return

    // Collect NPC ShaderMaterials — they have uModelColor + uBands + uRimColor
    // but NOT uLandColor / uSandColor / etc. (those are level materials)
    const npcMaterials: THREE.ShaderMaterial[] = []
    const seen = new Set<THREE.ShaderMaterial>()

    scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      const mat = child.material as THREE.ShaderMaterial
      if (!mat?.isShaderMaterial || !mat.uniforms) return
      if (seen.has(mat)) return
      const u = mat.uniforms
      // NPC character shader: has uModelColor + uBands + uRimColor but no level-material uniforms
      if (u['uModelColor'] && u['uBands'] && u['uRimColor']
          && !u['uLandColor'] && !u['uSandColor'] && !u['uConcreteColor']
          && !u['uWoodColor'] && !u['uWaterColor']) {
        // Skip if it's the player mesh
        const playerMesh = this.systems.playerController?.getMesh?.()
        let isPlayer = false
        if (playerMesh) {
          playerMesh.traverse((pc: THREE.Object3D) => {
            if (pc === child) isPlayer = true
          })
        }
        if (!isPlayer) {
          npcMaterials.push(mat)
          seen.add(mat)
        }
      }
    })

    if (npcMaterials.length === 0) {
      const folder = gui.addFolder('\uD83E\uDDCC NPC Shader')
      folder.add({ note: 'No NPC ShaderMaterials found (NPCs may not be loaded yet)' }, 'note').name('Status').disable()
      folder.close()
      return
    }

    const ref = npcMaterials[0].uniforms
    this.addToonShaderFolder(gui, '\uD83E\uDDCC NPC Shader', npcMaterials, ref)
  }

  /**
   * Shared helper: create a toon shader folder with the standard cel-shading uniforms.
   * Works for both player and NPC ShaderMaterials.
   */
  private addToonShaderFolder(
    gui: GUI,
    title: string,
    materials: THREE.ShaderMaterial[],
    ref: Record<string, { value: any }>,
  ): void {
    const folder = gui.addFolder(title)

    const setUniform = (name: string, value: any) => {
      for (const mat of materials) {
        if (mat.uniforms[name]) mat.uniforms[name].value = value
      }
    }
    const setColorUniform = (name: string, hex: string) => {
      for (const mat of materials) {
        if (mat.uniforms[name]) (mat.uniforms[name].value as THREE.Color).set(hex)
      }
    }

    const params: Record<string, any> = {}

    // Color & shading
    if (ref.uModelColor) {
      params.modelColor = '#' + (ref.uModelColor.value as THREE.Color).getHexString()
      folder.addColor(params, 'modelColor').name('Model Color').onChange((v: string) => setColorUniform('uModelColor', v))
    }
    if (ref.uAmbient) {
      params.ambient = ref.uAmbient.value
      folder.add(params, 'ambient', 0, 1, 0.01).name('Ambient').onChange((v: number) => setUniform('uAmbient', v))
    }
    if (ref.uBrightBoost) {
      params.brightBoost = ref.uBrightBoost.value
      folder.add(params, 'brightBoost', 0, 0.5, 0.01).name('Bright Boost').onChange((v: number) => setUniform('uBrightBoost', v))
    }
    if (ref.uBands) {
      params.bands = ref.uBands.value
      folder.add(params, 'bands', 1, 8, 1).name('Toon Bands').onChange((v: number) => setUniform('uBands', v))
    }

    // Rim light
    if (ref.uRimColor) {
      const rimFolder = folder.addFolder('\uD83D\uDCA1 Rim Light')
      params.rimColor = '#' + (ref.uRimColor.value as THREE.Color).getHexString()
      rimFolder.addColor(params, 'rimColor').name('Rim Color').onChange((v: string) => setColorUniform('uRimColor', v))
      if (ref.uRimStrength) {
        params.rimStrength = ref.uRimStrength.value
        rimFolder.add(params, 'rimStrength', 0, 1.5, 0.01).name('Rim Strength').onChange((v: number) => setUniform('uRimStrength', v))
      }
      if (ref.uRimPower) {
        params.rimPower = ref.uRimPower.value
        rimFolder.add(params, 'rimPower', 0.5, 8.0, 0.1).name('Rim Power').onChange((v: number) => setUniform('uRimPower', v))
      }
      rimFolder.close()
    }

    // Specular
    if (ref.uSpecStrength) {
      const specFolder = folder.addFolder('\u2728 Specular')
      params.specStrength = ref.uSpecStrength.value
      specFolder.add(params, 'specStrength', 0, 0.5, 0.01).name('Spec Strength').onChange((v: number) => setUniform('uSpecStrength', v))
      if (ref.uSpecPower) {
        params.specPower = ref.uSpecPower.value
        specFolder.add(params, 'specPower', 4, 128, 1).name('Spec Power').onChange((v: number) => setUniform('uSpecPower', v))
      }
      specFolder.close()
    }

    // Outline
    if (ref.uOutlineWidth) {
      const outFolder = folder.addFolder('\uD83D\uDD8A\uFE0F Outline')
      params.outlineWidth = ref.uOutlineWidth.value
      outFolder.add(params, 'outlineWidth', 0, 1, 0.01).name('Width').onChange((v: number) => setUniform('uOutlineWidth', v))
      if (ref.uOutlineColor) {
        params.outlineColor = '#' + (ref.uOutlineColor.value as THREE.Color).getHexString()
        outFolder.addColor(params, 'outlineColor').name('Color').onChange((v: string) => setColorUniform('uOutlineColor', v))
      }
      outFolder.close()
    }

    // Dominant lights
    if (ref.uLightColor) {
      const lightFolder = folder.addFolder('\u2600\uFE0F Dominant Lights')
      params.lightColor = '#' + (ref.uLightColor.value as THREE.Color).getHexString()
      lightFolder.addColor(params, 'lightColor').name('Light 1 Color').onChange((v: string) => setColorUniform('uLightColor', v))
      if (ref.uLightIntensity) {
        params.lightIntensity = ref.uLightIntensity.value
        lightFolder.add(params, 'lightIntensity', 0, 3, 0.01).name('Light 1 Intensity').onChange((v: number) => setUniform('uLightIntensity', v))
      }
      if (ref.uLight2Color) {
        params.light2Color = '#' + (ref.uLight2Color.value as THREE.Color).getHexString()
        lightFolder.addColor(params, 'light2Color').name('Light 2 Color').onChange((v: string) => setColorUniform('uLight2Color', v))
      }
      if (ref.uLight2Intensity) {
        params.light2Intensity = ref.uLight2Intensity.value
        lightFolder.add(params, 'light2Intensity', 0, 3, 0.01).name('Light 2 Intensity').onChange((v: number) => setUniform('uLight2Intensity', v))
      }
      lightFolder.close()
    }

    // Mesh shadow toggles
    const meshes: THREE.Mesh[] = []
    this.systems.scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      const mats = Array.isArray(child.material) ? child.material : [child.material]
      if (mats.some(m => materials.includes(m as THREE.ShaderMaterial))) meshes.push(child)
    })
    if (meshes.length > 0) {
      const shadowProxy = { castShadow: meshes[0].castShadow, receiveShadow: meshes[0].receiveShadow }
      folder.add(shadowProxy, 'castShadow').name('Cast Shadow')
        .onChange((v: boolean) => { for (const m of meshes) m.castShadow = v })
      folder.add(shadowProxy, 'receiveShadow').name('Receive Shadow')
        .onChange((v: boolean) => { for (const m of meshes) m.receiveShadow = v })
    }

    this.addPrintButton(folder, title, () => params)
    folder.close()
  }

  // ==========================================================================
  // TAB: MATERIALS
  // ==========================================================================

  /**
   * Scan the scene for ShaderMaterial meshes and create per-material
   * sub-folders with controls for colors, lighting, shadow, and noise uniforms.
   */
  private setupMaterialControls(gui: GUI): void {
    const scene = this.systems.scene
    if (!scene) return

    // Collect unique level ShaderMaterials keyed by a display name
    const matMap = new Map<string, THREE.ShaderMaterial>()
    scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      const mats = Array.isArray(child.material) ? child.material : [child.material]
      for (const m of mats) {
        if (!(m instanceof THREE.ShaderMaterial) || !m.uniforms) continue
        const key = this.classifyLevelMaterial(m)
        if (key && !matMap.has(key)) matMap.set(key, m)
      }
    })

    if (matMap.size === 0) {
      gui.add({ note: 'No level ShaderMaterials found' }, 'note').name('(empty)').disable()
      return
    }

    // Shared lighting uniforms (shared by reference across all land-type materials)
    const firstMat = matMap.values().next().value as THREE.ShaderMaterial
    if (firstMat.uniforms['uSunDirection']) {
      this.addSharedLightingFolder(gui, firstMat)
    }

    // Per-material folders
    for (const [name, mat] of matMap) {
      this.addLevelMaterialFolder(gui, name, mat)
    }
  }

  private classifyLevelMaterial(mat: THREE.ShaderMaterial): string | null {
    const u = mat.uniforms
    if (u['uLandColor'])         return 'Land'
    if (u['uSandColor'] && u['uSandDarkColor']) return 'Sand'
    if (u['uConcreteColor'])     return 'Concrete'
    if (u['uWoodColor'])         return 'Wood'
    if (u['uWaterColor'])        return 'Ocean'
    if (u['uBaseColor'])         return 'Platform'
    return null
  }

  private addSharedLightingFolder(gui: GUI, mat: THREE.ShaderMaterial): void {
    const folder = gui.addFolder('\u2600\uFE0F Shared Shader Lighting')
    const u = mat.uniforms

    if (u['uSunIntensity']) folder.add(u['uSunIntensity'], 'value', 0, 3, 0.05).name('Sun Intensity')
    if (u['uSunColor']) {
      const proxy = { color: (u['uSunColor'].value as THREE.Color).getHex() }
      folder.addColor(proxy, 'color').name('Sun Color').onChange((v: number) => (u['uSunColor'].value as THREE.Color).setHex(v))
    }
    if (u['uSunDirection']) {
      const dir = u['uSunDirection'].value as THREE.Vector3
      const sub = folder.addFolder('Sun Direction')
      sub.add(dir, 'x', -1, 1, 0.01).name('X')
      sub.add(dir, 'y', -1, 1, 0.01).name('Y')
      sub.add(dir, 'z', -1, 1, 0.01).name('Z')
      sub.close()
    }
    if (u['uSpotlightIntensity']) folder.add(u['uSpotlightIntensity'], 'value', 0, 5, 0.1).name('Spot Intensity')
    if (u['uSpotlightColor']) {
      const proxy = { color: (u['uSpotlightColor'].value as THREE.Color).getHex() }
      folder.addColor(proxy, 'color').name('Spot Color').onChange((v: number) => (u['uSpotlightColor'].value as THREE.Color).setHex(v))
    }
    if (u['uSpotlightAngle']) folder.add(u['uSpotlightAngle'], 'value', 0, Math.PI / 2, 0.01).name('Spot Angle')
    if (u['uSpotlightPenumbra']) folder.add(u['uSpotlightPenumbra'], 'value', 0, 1, 0.01).name('Spot Penumbra')
    if (u['uSpotlightDistance']) folder.add(u['uSpotlightDistance'], 'value', 0, 200, 1).name('Spot Distance')

    this.addPrintButton(folder, '\u2600\uFE0F Shared Shader Lighting', () => {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(u)) {
        if (!k.startsWith('uSun') && !k.startsWith('uSpotlight')) continue
        out[k] = v.value instanceof THREE.Color ? '#' + v.value.getHexString()
          : v.value instanceof THREE.Vector3 ? { x: v.value.x, y: v.value.y, z: v.value.z }
          : v.value
      }
      return out
    })
    folder.close()
  }

  private addLevelMaterialFolder(gui: GUI, name: string, mat: THREE.ShaderMaterial): void {
    const folder = gui.addFolder(`\uD83C\uDFA8 ${name}`)
    const u = mat.uniforms

    // Colors
    const colorUniforms = [
      'uLandColor', 'uRockColor', 'uSandColor', 'uSandDarkColor',
      'uConcreteColor', 'uConcreteDarkColor', 'uWoodColor', 'uWoodDarkColor',
      'uBaseColor', 'uWaterColor', 'uDeepWaterColor', 'uFoamColor',
    ]
    for (const key of colorUniforms) {
      if (!u[key]) continue
      const proxy = { color: (u[key].value as THREE.Color).getHex() }
      folder.addColor(proxy, 'color').name(key.replace(/^u/, '')).onChange((v: number) => (u[key].value as THREE.Color).setHex(v))
    }

    // Numeric per-material uniforms
    const numericUniforms: Array<[string, string, number, number, number]> = [
      ['uElevation',          'Elevation',           0, 20, 0.1],
      ['uRoughness',          'Roughness',           0, 5, 0.05],
      ['uMoisture',           'Moisture',            0, 1, 0.01],
      ['uIslandRadius',       'Island Radius',       1, 100, 0.5],
      ['uCoastSmoothness',    'Coast Smoothness',    0, 20, 0.1],
      ['uSeaLevel',           'Sea Level',         -20, 10, 0.1],
      ['uScale',              'Scale',             0.1, 5, 0.05],
      ['uTransparency',       'Transparency',        0, 1, 0.01],
      ['uReflectionStrength', 'Reflection',          0, 1, 0.01],
      ['uAmplitude',          'Wave Amplitude',      0, 5, 0.05],
      ['uWaveLength',         'Wave Length',       0.1, 10, 0.1],
      ['uWaveSpeed',          'Wave Speed',        0.1, 5, 0.1],
      ['uWindStrength',       'Wind Strength',       0, 5, 0.1],
    ]
    for (const [key, label, min, max, step] of numericUniforms) {
      if (u[key] === undefined) continue
      folder.add(u[key], 'value', min, max, step).name(label)
    }

    if (u['uWindDirection']) {
      const wd = u['uWindDirection'].value as THREE.Vector2
      const sub = folder.addFolder('Wind Direction')
      sub.add(wd, 'x', -1, 1, 0.01).name('X')
      sub.add(wd, 'y', -1, 1, 0.01).name('Y')
      sub.close()
    }

    // Mesh shadow toggles
    const meshes: THREE.Mesh[] = []
    this.systems.scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      const mats = Array.isArray(child.material) ? child.material : [child.material]
      if (mats.includes(mat)) meshes.push(child)
    })
    if (meshes.length > 0) {
      const shadowProxy = { castShadow: meshes[0].castShadow, receiveShadow: meshes[0].receiveShadow }
      folder.add(shadowProxy, 'castShadow').name('Cast Shadow')
        .onChange((v: boolean) => { for (const m of meshes) m.castShadow = v })
      folder.add(shadowProxy, 'receiveShadow').name('Receive Shadow')
        .onChange((v: boolean) => { for (const m of meshes) m.receiveShadow = v })
    }

    this.addPrintButton(folder, `\uD83C\uDFA8 ${name}`, () => {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(u)) {
        if (k.startsWith('uSun') || k.startsWith('uSpotlight') || k === 'isOrthographic') continue
        if (v.value instanceof THREE.Color) out[k] = '#' + v.value.getHexString()
        else if (v.value instanceof THREE.Vector3) out[k] = { x: v.value.x, y: v.value.y, z: v.value.z }
        else if (v.value instanceof THREE.Vector2) out[k] = { x: v.value.x, y: v.value.y }
        else if (typeof v.value === 'number') out[k] = v.value
      }
      if (meshes.length > 0) {
        out._castShadow = meshes[0].castShadow
        out._receiveShadow = meshes[0].receiveShadow
      }
      return out
    })
    folder.close()
  }

  // ==========================================================================
  // TAB: BATTLE
  // ==========================================================================

  private setupDialogueCameraControls(gui: GUI): void {
    const cam = this.systems.cameraManager
    if (!cam || !cam.dialogueCameraParams) return

    const folder = gui.addFolder('\uD83D\uDCFD\uFE0F Dialogue Camera')
    const params = cam.dialogueCameraParams

    folder.add(params, 'frontDist', 1, 10, 0.1).name('Front Distance')
    folder.add(params, 'bodyCenter', 0, 3, 0.05).name('Body Center Y')
    folder.add(params, 'fov', 20, 90, 1).name('FOV')
    if ('occlusionEnabled' in cam) folder.add(cam, 'occlusionEnabled').name('Occlusion (dialogue + battle)')

    this.addPrintButton(folder, '\uD83D\uDCFD\uFE0F Dialogue Camera', () => params)
    folder.close()
  }

  private setupBattleCameraControls(gui: GUI): void {
    const battleCtrl = this.systems.cameraManager?.getBattleCameraController?.()
    if (!battleCtrl) return

    const folder = gui.addFolder('\u2694\uFE0F Battle Camera')

    const modeProxy = { mobileMode: battleCtrl.mobileModeActive }
    folder.add(modeProxy, 'mobileMode').name('\uD83D\uDCF1 Mobile Camera Mode')
      .onChange((v: boolean) => battleCtrl.setMobileMode(v))
    const camMgr = this.systems.cameraManager
    if (camMgr && 'occlusionEnabled' in camMgr) folder.add(camMgr, 'occlusionEnabled').name('Occlusion (dialogue + battle)')

    const shots: BattleShotType[] = [
      'menuIdle', 'attackerFocus', 'strikeImpact', 'targetReaction',
      'enemyFocus', 'playerReaction', 'deathHold', 'victoryPose', 'wideAction', 'overShoulder',
    ]

    const buildShotFolder = (parent: GUI, table: Record<BattleShotType, ReturnType<typeof battleCtrl.getShotParams>>) => {
      for (const type of shots) {
        const params = table[type]
        const sub = parent.addFolder(type)

        sub.add(params, 'fwdOffset',        -12, 12,  0.1).name('fwd offset')
        sub.add(params, 'sideOffset',       -12, 12,  0.1).name('side offset')
        sub.add(params, 'heightOffset',       0, 16,  0.1).name('height offset')
        sub.add(params, 'lookFwdOffset',    -6,   6,  0.05).name('look fwd offset')
        sub.add(params, 'lookSideOffset',   -6,   6,  0.05).name('look side offset')
        sub.add(params, 'lookHeightOffset',   0,  4,  0.05).name('look height')
        sub.add(params, 'fov',              20, 90,  1).name('FOV')

        sub.add({
          preview: () => {
            if (battleCtrl.active) battleCtrl.previewShot(type)
            else console.warn(`\u2694\uFE0F [BattleCam] Not active \u2014 enter a battle first.`)
          },
        }, 'preview').name('\u25B6 Preview shot')
        sub.close()
      }
    }

    const shotsFolder = folder.addFolder('Desktop Shot Params')
    buildShotFolder(shotsFolder, SHOT_PARAMS)
    shotsFolder.close()

    const mobileShotsFolder = folder.addFolder('\uD83D\uDCF1 Mobile Shot Params')
    buildShotFolder(mobileShotsFolder, SHOT_PARAMS_MOBILE)
    mobileShotsFolder.close()

    const animSync = this.systems.battleAnimSync
    if (animSync) {
      const syncFolder = folder.addFolder('Anim Sync Points')
      const clips = animSync.getRegisteredClips()
      for (const clipName of clips) {
        const clipFolder = syncFolder.addFolder(clipName)
        const points = animSync.getSyncPoints(clipName)
        for (const point of points) {
          clipFolder.add(point, 'fraction', 0, 1, 0.01).name(point.label)
            .onChange(() => animSync.resortSyncPoints(clipName))
        }
        clipFolder.close()
      }
      syncFolder.close()

      // Live status
      const statusFolder = folder.addFolder('Live Status')
      const statusProxy = { clip: '\u2014', character: '\u2014', mode: '\u2014', fraction: 0, nextEvent: '\u2014', queue: 0 }
      statusFolder.add(statusProxy, 'clip').name('clip').listen().disable()
      statusFolder.add(statusProxy, 'character').name('character').listen().disable()
      statusFolder.add(statusProxy, 'mode').name('mode').listen().disable()
      statusFolder.add(statusProxy, 'fraction', 0, 1).name('progress').listen().disable()
      statusFolder.add(statusProxy, 'nextEvent').name('next event').listen().disable()
      statusFolder.add(statusProxy, 'queue', 0, 10, 1).name('queue').listen().disable()

      this.intervals.push(window.setInterval(() => {
        const s = animSync.getActiveStatus()
        statusProxy.clip      = s.clipName ?? '\u2014'
        statusProxy.character = s.characterId ?? '\u2014'
        statusProxy.mode      = s.mode ?? '\u2014'
        statusProxy.fraction  = s.fraction
        statusProxy.nextEvent = s.nextEvent ?? '\u2014'
        statusProxy.queue     = s.queueLength
      }, 100))
      statusFolder.open()
    }

    // Global actions
    folder.add({ print: () => battleCtrl.printConfig('desktop') }, 'print').name('\uD83D\uDCCB Print desktop shot config')
    folder.add({ print: () => battleCtrl.printConfig('mobile') }, 'print').name('\uD83D\uDCF1 Print mobile shot config')
    if (animSync) {
      folder.add({ print: () => animSync.printSyncPoints() }, 'print').name('\uD83C\uDFAC Print sync points')
      folder.add({ print: () => { battleCtrl.printConfig(); animSync.printSyncPoints() } }, 'print').name('\uD83D\uDCBE Print all')
    }

    folder.close()
  }

  private setupVictoryControls(gui: GUI): void {
    const params = this.systems.battleSystem?.victoryParams
    if (!params) return

    const folder = gui.addFolder('Victory Event')
    folder.add(params, 'titleDuration', 1, 8, 0.1).name('Title duration')
    folder.add(params, 'fadeDuration', 0.1, 2, 0.05).name('Fade duration')
    folder.add(params, 'expPerEnemy', 1, 500, 1).name('EXP per enemy')
    folder.add(params, 'expForNextLevel', 10, 1000, 10).name('EXP next level')
    this.addPrintButton(folder, 'Victory Event', () => params)
    folder.close()
  }

  private setupEnemyIntelControls(gui: GUI): void {
    const battle = this.systems.battleSystem
    if (!battle) return

    const folder = gui.addFolder('Enemy Intel')
    const proxy = { revealed: battle.isEnemyStatsRevealed() }
    folder.add(proxy, 'revealed').name('Reveal enemy stats')
      .onChange((v: boolean) => battle.setEnemyStatsRevealed(v))
    folder.close()
  }

  // ==========================================================================
  // NEW SECTIONS: Water, Locomotion, Diagnostics, Session
  // ==========================================================================

  private setupWaterControls(gui: GUI): void {
    const water = this.systems.waterSystem
    if (!water) return

    const folder = gui.addFolder('\uD83C\uDF0A Water')
    const cfg = water.config
    folder.add(cfg, 'followWaves').name('Float follows waves')
    folder.add(cfg, 'waveInfluence', 0, 1, 0.05).name('Wave influence')
    folder.add(cfg, 'bobAmplitude', 0, 0.5, 0.01).name('Idle bob amplitude')
    folder.add(cfg, 'bobFrequency', 0, 3, 0.05).name('Idle bob frequency')

    const vols = folder.addFolder('Volumes')
    for (const v of water.getVolumes()) {
      const sub = vols.addFolder(`${v.kind}: ${v.id}`)
      sub.add(v, 'surfaceY', -20, 20, 0.05).name('Surface Y')
      sub.add(v, 'enabled').name('Enabled')
      sub.close()
    }
    vols.close()

    this.addPrintButton(folder, '\uD83C\uDF0A Water', () => ({
      ...cfg,
      volumes: water.getVolumes().map(v => ({ id: v.id, kind: v.kind, surfaceY: v.surfaceY, bounds: v.bounds, enabled: v.enabled })),
    }))
    folder.close()
  }

  private setupLocomotionControls(gui: GUI): void {
    const player = this.systems.playerController
    const config = player?.getConfig?.()
    if (!config || config.swimSpeed === undefined) return

    const sync = (key: string) => (v: number) => player.updateConfig?.({ [key]: v })

    const swim = gui.addFolder('\uD83C\uDFCA Swim / Float')
    const swimKeys = ['swimSpeed', 'swimFastSpeed', 'swimEnterDepth', 'swimExitDepth', 'swimFloatDepth', 'buoyancy'] as const
    swim.add(config, 'swimSpeed', 0.5, 6, 0.1).name('Swim speed').onChange(sync('swimSpeed'))
    swim.add(config, 'swimFastSpeed', 1, 10, 0.1).name('Fast swim speed').onChange(sync('swimFastSpeed'))
    swim.add(config, 'swimEnterDepth', 0.3, 3, 0.05).name('Enter depth').onChange(sync('swimEnterDepth'))
    swim.add(config, 'swimExitDepth', 0.2, 3, 0.05).name('Exit depth').onChange(sync('swimExitDepth'))
    swim.add(config, 'swimFloatDepth', 0, 2.5, 0.05).name('Feet below surface').onChange(sync('swimFloatDepth'))
    swim.add(config, 'buoyancy', 1, 20, 0.5).name('Buoyancy stiffness').onChange(sync('buoyancy'))
    const live = { swimming: false, pushing: false }
    swim.add(live, 'swimming').name('Swimming (live)').listen().disable()
    this.addPrintButton(swim, '\uD83C\uDFCA Swim / Float', () => Object.fromEntries(swimKeys.map(k => [k, config[k]])))
    swim.close()

    const push = gui.addFolder('\uD83E\uDEF8 Wall Push')
    const pushKeys = ['maxWalkableSlope', 'maxStepHeight', 'pushMinFacing'] as const
    push.add(config, 'maxWalkableSlope', 0.3, 3, 0.05).name('Max walkable slope (rise/run)').onChange(sync('maxWalkableSlope'))
    push.add(config, 'maxStepHeight', 0.1, 2, 0.05).name('Max step height').onChange(sync('maxStepHeight'))
    push.add(config, 'pushMinFacing', 0, 1, 0.05).name('Push facing threshold').onChange(sync('pushMinFacing'))
    push.add(live, 'pushing').name('Pushing (live)').listen().disable()
    this.addPrintButton(push, '\uD83E\uDEF8 Wall Push', () => Object.fromEntries(pushKeys.map(k => [k, config[k]])))
    push.close()

    this.intervals.push(window.setInterval(() => {
      live.swimming = player.isSwimming?.() ?? false
      live.pushing = player.isPushing?.() ?? false
    }, 150))
  }

  private setupDiagnosticsControls(gui: GUI): void {
    const renderer = this.systems.renderer
    const stats = gui.addFolder('\uD83D\uDCC8 Renderer (live)')
    const live = { drawCalls: 0, triangles: 0, geometries: 0, textures: 0, programs: 0 }
    stats.add(live, 'drawCalls').name('Draw calls').listen().disable()
    stats.add(live, 'triangles').name('Triangles').listen().disable()
    stats.add(live, 'geometries').name('Geometries').listen().disable()
    stats.add(live, 'textures').name('Textures').listen().disable()
    stats.add(live, 'programs').name('Shader programs').listen().disable()
    this.intervals.push(window.setInterval(() => {
      live.drawCalls = renderer.info.render.calls
      live.triangles = renderer.info.render.triangles
      live.geometries = renderer.info.memory.geometries
      live.textures = renderer.info.memory.textures
      live.programs = renderer.info.programs?.length ?? 0
    }, 250))
    this.addPrintButton(stats, '\uD83D\uDCC8 Renderer', () => live)
    stats.open()

    const helpers = gui.addFolder('\uD83E\uDDED Scene Helpers')
    const helperState = { visible: true }
    helpers.add(helperState, 'visible').name('Grid / axes / frustum')
      .onChange((v: boolean) => this.systems.setHelpersVisible?.(v))
    helpers.close()

    const tools = gui.addFolder('\uD83D\uDEE0\uFE0F Console Tools')
    const call = (name: string) => () => {
      const fn = (window as any)[name]
      if (typeof fn === 'function') {
        const out = fn()
        if (out !== undefined) console.log(`\uD83D\uDCCB [${name}]`, out)
      } else {
        console.warn(`\u274C ${name}() is not available`)
      }
    }
    tools.add({ run: call('getPerformanceStats') }, 'run').name('Performance stats')
    tools.add({ run: call('analyzePerformance') }, 'run').name('Analyze rendering')
    tools.add({ run: call('showObjectBreakdown') }, 'run').name('Object breakdown')
    tools.add({ run: call('simulateInstancing') }, 'run').name('Simulate instancing')
    tools.close()
  }

  private setupSessionControls(gui: GUI): void {
    const folder = gui.addFolder('\uD83D\uDCBE Session')
    folder.add({ print: () => this.printAllConfigs() }, 'print').name('\uD83D\uDCCB Print ALL configs to console')
    folder.add({ collapse: () => this.closeAllPanels() }, 'collapse').name('\u21A7 Collapse all panels')
    folder.add({ reset: () => this.resetLayout() }, 'reset').name('\u21BA Reset editor layout')
    if (this.systems.disableDebug) {
      folder.add({ exit: () => this.systems.disableDebug?.() }, 'exit').name('\u23FB Exit debug mode (F2)')
    }
    folder.open()
  }

  // ==========================================================================
  // EDITOR CHROME (border strips + panels)
  // ==========================================================================

  private buildChrome(): void {
    const root = document.createElement('div')
    root.id = 'debug-editor'
    Object.assign(root.style, {
      position: 'fixed', inset: '0', zIndex: '15000', pointerEvents: 'none',
      fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '11px', color: THEME.text,
    } as Partial<CSSStyleDeclaration>)
    this.container.appendChild(root)
    this.root = root

    // Keep editor typing/clicks away from game input, and hand focus back after a drag.
    const isToggleKey = (e: KeyboardEvent) => e.key === 'F2'
    root.addEventListener('keydown', (e) => { if (!isToggleKey(e)) e.stopPropagation() })
    root.addEventListener('keyup', (e) => { if (!isToggleKey(e)) e.stopPropagation() })
    root.addEventListener('pointerup', () => {
      requestAnimationFrame(() => {
        const active = document.activeElement as HTMLElement | null
        if (active && root.contains(active) && active.tagName !== 'INPUT') active.blur()
        else if (active && active.tagName === 'INPUT' && (active as HTMLInputElement).type !== 'text') active.blur()
      })
    })

    const strip = (edge: DockEdge, title: string): void => {
      const el = document.createElement('div')
      el.dataset.dock = edge
      const horizontal = edge === 'top' || edge === 'bottom'
      Object.assign(el.style, {
        position: 'absolute', pointerEvents: 'auto', display: 'flex', alignItems: 'center',
        background: THEME.strip, userSelect: 'none', boxSizing: 'border-box',
        flexDirection: horizontal ? 'row' : 'column', gap: '2px',
        ...(edge === 'top'    ? { top: '0', left: '0', right: '0', height: `${STRIP}px`, borderBottom: `1px solid ${THEME.border}`, padding: '0 6px' } : {}),
        ...(edge === 'bottom' ? { bottom: '0', left: '0', right: '0', height: `${STRIP}px`, borderTop: `1px solid ${THEME.border}`, padding: '0 6px' } : {}),
        ...(edge === 'left'   ? { top: `${STRIP}px`, bottom: `${STRIP}px`, left: '0', width: `${STRIP}px`, borderRight: `1px solid ${THEME.border}`, padding: '6px 0' } : {}),
        ...(edge === 'right'  ? { top: `${STRIP}px`, bottom: `${STRIP}px`, right: '0', width: `${STRIP}px`, borderLeft: `1px solid ${THEME.border}`, padding: '6px 0' } : {}),
      } as Partial<CSSStyleDeclaration>)

      const label = document.createElement('div')
      label.textContent = title
      Object.assign(label.style, {
        color: THEME.dim, fontSize: '9px', letterSpacing: '1px', textTransform: 'uppercase',
        padding: horizontal ? '0 8px 0 2px' : '2px 0 8px',
        ...(horizontal ? {} : { writingMode: 'vertical-rl', transform: edge === 'left' ? 'rotate(180deg)' : '' }),
      } as Partial<CSSStyleDeclaration>)
      el.appendChild(label)

      const tabs = document.createElement('div')
      Object.assign(tabs.style, {
        display: 'flex', flexDirection: horizontal ? 'row' : 'column', gap: '2px',
        alignItems: 'center', flex: '1', minWidth: '0', minHeight: '0',
      } as Partial<CSSStyleDeclaration>)
      el.appendChild(tabs)
      this.stripTabs[edge] = tabs

      if (edge === 'top') {
        const brand = document.createElement('div')
        brand.innerHTML = '<b style="color:#fff">\uD83D\uDEE0 EDITOR</b> <span style="opacity:.6">F2 / Ctrl+Shift+D to exit</span>'
        Object.assign(brand.style, { color: THEME.dim, fontSize: '10px', whiteSpace: 'nowrap' })
        el.appendChild(brand)
      }

      root.appendChild(el)
      this.strips[edge] = el
    }

    strip('top', 'Gameplay')
    strip('left', 'World')
    strip('right', 'Actors')
    strip('bottom', 'Tools')
  }

  /** Add a panel (built-in or external). Re-adding an id replaces nothing — the first wins. */
  public addPanel(def: EditorPanelDef): void {
    if (!this.root || this.panels.has(def.id)) return
    const tabsHost = this.stripTabs[def.dock]
    if (!tabsHost) return
    const horizontal = def.dock === 'top' || def.dock === 'bottom'

    // ── Border tab button ───────────────────────────────────────────────
    const tab = document.createElement('div')
    tab.dataset.tab = def.id
    tab.title = def.label
    tab.textContent = `${def.icon} ${def.label}`
    Object.assign(tab.style, {
      cursor: 'pointer', whiteSpace: 'nowrap', color: THEME.text, borderRadius: '3px',
      padding: horizontal ? '3px 8px' : '8px 3px', border: '1px solid transparent',
      transition: 'background .12s, color .12s, border-color .12s',
      ...(horizontal ? {} : { writingMode: 'vertical-rl', transform: def.dock === 'left' ? 'rotate(180deg)' : '' }),
    } as Partial<CSSStyleDeclaration>)
    tab.addEventListener('click', () => this.togglePanel(def.id))
    tabsHost.appendChild(tab)

    // ── Panel container ─────────────────────────────────────────────────
    const panel = document.createElement('div')
    panel.dataset.panel = def.id
    Object.assign(panel.style, {
      position: 'absolute', pointerEvents: 'auto', display: 'none', flexDirection: 'column',
      width: '340px', background: THEME.panel, border: `1px solid ${THEME.border}`,
      boxShadow: '0 8px 28px rgba(0,0,0,.45)', boxSizing: 'border-box',
      ...(def.dock === 'left'   ? { top: `${STRIP + 4}px`, left: `${STRIP + 4}px`, maxHeight: `calc(100% - ${STRIP * 2 + 8}px)` } : {}),
      ...(def.dock === 'right'  ? { top: `${STRIP + 4}px`, right: `${STRIP + 4}px`, maxHeight: `calc(100% - ${STRIP * 2 + 8}px)` } : {}),
      ...(def.dock === 'top'    ? { top: `${STRIP + 4}px`, maxHeight: '70%' } : {}),
      ...(def.dock === 'bottom' ? { bottom: `${STRIP + 4}px`, maxHeight: '70%' } : {}),
    } as Partial<CSSStyleDeclaration>)

    // Header
    const header = document.createElement('div')
    Object.assign(header.style, {
      display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 8px',
      borderBottom: `1px solid ${THEME.border}`, background: 'rgba(255,255,255,0.03)',
    } as Partial<CSSStyleDeclaration>)
    const title = document.createElement('div')
    title.textContent = `${def.icon}  ${def.label}`
    Object.assign(title.style, { flex: '1', fontWeight: 'bold', color: '#fff', fontSize: '12px' })
    header.appendChild(title)
    header.appendChild(this.makeIconButton('\u229E', 'Expand all folders', () => this.setFoldersOpen(def.id, true)))
    header.appendChild(this.makeIconButton('\u229F', 'Collapse all folders', () => this.setFoldersOpen(def.id, false)))
    header.appendChild(this.makeIconButton('\uD83D\uDCCB', 'Print every config in this panel', () => this.printPanelConfigs(def.id)))
    header.appendChild(this.makeIconButton('\u2715', 'Close panel', () => this.closePanel(def.id)))
    panel.appendChild(header)

    // Search
    const search = document.createElement('input')
    search.type = 'text'
    search.placeholder = 'Filter controls\u2026'
    Object.assign(search.style, {
      margin: '6px 8px 4px', padding: '4px 6px', background: '#0c0e1a', color: THEME.text,
      border: `1px solid ${THEME.border}`, borderRadius: '3px', font: 'inherit', outline: 'none',
    } as Partial<CSSStyleDeclaration>)
    search.addEventListener('input', () => this.applyFilter(def.id))
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { search.value = ''; this.applyFilter(def.id); search.blur() }
    })
    panel.appendChild(search)

    // Section nav (nested categories)
    const nav = document.createElement('div')
    Object.assign(nav.style, {
      display: 'flex', flexWrap: 'wrap', gap: '3px', padding: '2px 8px 6px',
      borderBottom: `1px solid ${THEME.border}`,
    } as Partial<CSSStyleDeclaration>)
    panel.appendChild(nav)

    // Body
    const body = document.createElement('div')
    Object.assign(body.style, { overflowY: 'auto', overflowX: 'hidden', flex: '1', minHeight: '0' })
    panel.appendChild(body)

    const gui = new GUI({ autoPlace: false, width: 338, title: def.label })
    gui.domElement.style.width = '100%'
    const rootTitle = gui.domElement.querySelector(':scope > .title') as HTMLElement | null
    if (rootTitle) rootTitle.style.display = 'none'
    body.appendChild(gui.domElement)

    this.root.appendChild(panel)
    this.panels.set(def.id, {
      def: { ...def, sections: [...def.sections] },
      tab, root: panel, body, nav, search, gui, built: false,
      solo: this.layout.solo[def.id] ?? null,
    })
  }

  /** Add a section to a panel; builds immediately if the panel is already built. */
  public addSection(panelId: string, section: EditorSectionDef): void {
    const p = this.panels.get(panelId)
    if (!p) {
      logger.warn(LogModule.SYSTEM, `Debug editor: unknown panel "${panelId}" for section "${section.id}"`)
      return
    }
    if (p.def.sections.some(s => s.id === section.id)) return
    p.def.sections.push(section)
    if (p.built) {
      this.buildSection(p, section)
      this.refreshNav(p)
    }
  }

  private buildSection(p: PanelRuntime, section: EditorSectionDef): void {
    try {
      section.build(p.gui, this.systems)
    } catch (error) {
      logger.error(LogModule.SYSTEM, `Debug editor: section "${p.def.id}/${section.id}" failed`, error)
    }
  }

  private ensureBuilt(p: PanelRuntime): void {
    if (p.built) return
    p.built = true
    for (const section of p.def.sections) this.buildSection(p, section)
    if (p.gui.folders.length === 0 && p.gui.controllers.length === 0) {
      p.gui.add({ note: 'No systems available for this panel yet' }, 'note').name('Status').disable()
    }
    this.refreshNav(p)
  }

  private togglePanel(id: string): void {
    const p = this.panels.get(id)
    if (!p) return
    if (this.openByEdge[p.def.dock] === id) this.closePanel(id)
    else this.openPanel(id)
  }

  private openPanel(id: string): void {
    const p = this.panels.get(id)
    if (!p) return
    const edge = p.def.dock
    const current = this.openByEdge[edge]
    if (current && current !== id) this.closePanel(current)

    this.ensureBuilt(p)
    // Async sections (e.g. player shader after model load) may have appeared since.
    this.refreshNav(p)
    p.root.style.display = 'flex'
    if (edge === 'top' || edge === 'bottom') {
      const left = Math.max(STRIP + 4, Math.min(p.tab.offsetLeft, window.innerWidth - 344 - STRIP))
      p.root.style.left = `${left}px`
    }
    this.styleTab(p, true)
    this.openByEdge[edge] = id
    this.layout.open[edge] = id
    this.saveLayout()
  }

  private closePanel(id: string): void {
    const p = this.panels.get(id)
    if (!p) return
    p.root.style.display = 'none'
    this.styleTab(p, false)
    if (this.openByEdge[p.def.dock] === id) {
      this.openByEdge[p.def.dock] = null
      this.layout.open[p.def.dock] = null
      this.saveLayout()
    }
  }

  private closeAllPanels(): void {
    for (const id of this.panels.keys()) this.closePanel(id)
  }

  private resetLayout(): void {
    this.closeAllPanels()
    this.layout = { open: {}, solo: {} }
    for (const p of this.panels.values()) {
      p.solo = null
      p.search.value = ''
      if (p.built) { this.applyFilter(p.def.id); this.refreshNav(p) }
    }
    try { localStorage.removeItem(LAYOUT_STORAGE_KEY) } catch { /* storage unavailable */ }
  }

  private styleTab(p: PanelRuntime, active: boolean): void {
    p.tab.style.background = active ? THEME.accentBg : 'transparent'
    p.tab.style.borderColor = active ? THEME.accent : 'transparent'
    p.tab.style.color = active ? '#fff' : THEME.text
  }

  private makeIconButton(symbol: string, tooltip: string, onClick: () => void): HTMLElement {
    const b = document.createElement('div')
    b.textContent = symbol
    b.title = tooltip
    Object.assign(b.style, {
      cursor: 'pointer', padding: '1px 5px', borderRadius: '3px', color: THEME.dim, fontSize: '12px',
    } as Partial<CSSStyleDeclaration>)
    b.addEventListener('mouseenter', () => { b.style.color = '#fff'; b.style.background = 'rgba(255,255,255,.08)' })
    b.addEventListener('mouseleave', () => { b.style.color = THEME.dim; b.style.background = 'transparent' })
    b.addEventListener('click', onClick)
    return b
  }

  // ── Section navigation (chips = top-level folders of the panel) ─────────

  private refreshNav(p: PanelRuntime): void {
    p.nav.innerHTML = ''
    const folders = p.gui.folders
    if (folders.length <= 1) {
      p.nav.style.display = 'none'
      p.solo = null
      this.applySolo(p)
      return
    }
    p.nav.style.display = 'flex'
    if (p.solo && !folders.some(f => f._title === p.solo)) p.solo = null

    const chip = (label: string, key: string | null) => {
      const c = document.createElement('div')
      c.textContent = label
      const active = p.solo === key
      Object.assign(c.style, {
        cursor: 'pointer', padding: '2px 7px', borderRadius: '10px', whiteSpace: 'nowrap',
        border: `1px solid ${active ? THEME.accent : THEME.border}`,
        background: active ? THEME.accentBg : 'transparent', color: active ? '#fff' : THEME.text,
      } as Partial<CSSStyleDeclaration>)
      c.addEventListener('click', () => {
        p.solo = key
        this.layout.solo[p.def.id] = key
        this.saveLayout()
        this.refreshNav(p)
        if (key) {
          const f = p.gui.folders.find(f => f._title === key)
          f?.open()
          p.body.scrollTop = 0
        }
      })
      p.nav.appendChild(c)
    }
    chip('All', null)
    for (const f of folders) chip(f._title, f._title)
    this.applySolo(p)
  }

  private applySolo(p: PanelRuntime): void {
    for (const f of p.gui.folders) {
      f.domElement.style.display = !p.solo || f._title === p.solo ? '' : 'none'
    }
  }

  private applyFilter(panelId: string): void {
    const p = this.panels.get(panelId)
    if (!p) return
    const q = p.search.value.trim().toLowerCase()

    // A folder whose title matches reveals its whole subtree.
    const visit = (folder: GUI, ancestorMatch: boolean): boolean => {
      const selfMatch = ancestorMatch || (!!q && folder._title.toLowerCase().includes(q))
      let anyVisible = false
      for (const c of folder.controllers) {
        const show = !q || selfMatch || c._name.toLowerCase().includes(q)
        c.show(show)
        anyVisible ||= show
      }
      for (const sub of folder.folders) {
        anyVisible = visit(sub, selfMatch) || anyVisible
      }
      if (folder !== p.gui) {
        const show = !q || selfMatch || anyVisible
        folder.show(show)
        if (q && show) folder.open()
        return show
      }
      return anyVisible
    }
    visit(p.gui, false)

    if (q) {
      for (const f of p.gui.folders) f.domElement.style.removeProperty('display')
    } else {
      this.applySolo(p)
    }
  }

  private setFoldersOpen(panelId: string, open: boolean): void {
    const p = this.panels.get(panelId)
    if (!p) return
    for (const f of p.gui.foldersRecursive()) open ? f.open() : f.close()
  }

  // ── Print helpers ───────────────────────────────────────────────────────

  /** Invoke every "Print config to console" button inside a panel. */
  private printPanelConfigs(panelId: string): number {
    const p = this.panels.get(panelId)
    if (!p) return 0
    this.ensureBuilt(p)
    let n = 0
    for (const c of p.gui.controllersRecursive()) {
      const fn = (c.object as Record<string, unknown>)[c.property]
      if (c.property === 'print' && typeof fn === 'function') {
        (fn as () => void).call(c.object)
        n++
      }
    }
    if (n === 0) console.log(`\uD83D\uDCCB [${p.def.label}] no printable configs`)
    return n
  }

  private printAllConfigs(): void {
    console.group('\uD83D\uDCCB Debug editor \u2014 all configs')
    for (const id of this.panels.keys()) {
      if (id === 'session') continue
      this.printPanelConfigs(id)
    }
    console.groupEnd()
  }

  // ── Layout persistence ──────────────────────────────────────────────────

  private loadLayout(): EditorLayoutState {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY)
      if (!raw) return { open: {}, solo: {} }
      const parsed = JSON.parse(raw)
      const open: EditorLayoutState['open'] = {}
      for (const edge of ['left', 'right', 'top', 'bottom'] as DockEdge[]) {
        if (typeof parsed?.open?.[edge] === 'string') open[edge] = parsed.open[edge]
      }
      const solo: Record<string, string | null> = {}
      if (parsed?.solo && typeof parsed.solo === 'object') {
        for (const [k, v] of Object.entries(parsed.solo)) {
          if (typeof v === 'string') solo[k] = v
        }
      }
      return { open, solo }
    } catch {
      return { open: {}, solo: {} }
    }
  }

  private saveLayout(): void {
    try { localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(this.layout)) } catch { /* storage unavailable */ }
  }

  // ==========================================================================
  // SHARED UTILITIES
  // ==========================================================================

  private addPrintButton(folder: any, label: string, getData: () => unknown): void {
    addEditorPrintButton(folder, label, getData)
  }

  public show(): void {
    if (this.root) this.root.style.display = ''
  }

  public hide(): void {
    if (this.root) this.root.style.display = 'none'
  }

  public toggle(): void {
    if (this.root) this.root.style.display = this.root.style.display === 'none' ? '' : 'none'
  }

  public dispose(): void {
    for (const id of this.intervals) window.clearInterval(id)
    this.intervals = []
    for (const p of this.panels.values()) p.gui.destroy()
    this.panels.clear()
    if (this.root) { this.root.remove(); this.root = null }
    this.strips = {}
    this.stripTabs = {}
    this.openByEdge = {}
    if (activeEditor === this) activeEditor = null
    logger.info(LogModule.SYSTEM, 'Debug editor disposed')
  }

  /** GUI of the most recently opened panel (legacy accessor). */
  public getGUI(): GUI | null {
    for (const edge of ['right', 'left', 'top', 'bottom'] as DockEdge[]) {
      const id = this.openByEdge[edge]
      if (id) return this.panels.get(id)?.gui ?? null
    }
    return null
  }
}
