/**
 * FieldInteractableSystem — world objects that react to ability verbs.
 *
 * Every interactable has a `kind`. A kind is data:
 *   states     — visual + collider per state (puddle: water / ice / dry)
 *   reactions  — verb id → transition or behaviour, gated by current state
 *
 * Abilities never know about puddles; puddles know about verbs. Adding a new
 * puzzle object = adding a kind. Adding a new verb = adding reactions to the
 * kinds that should respond. See docs/ABILITY_SYSTEM.md › Field interactables.
 */
import * as THREE from 'three'
import type { CollisionSystem } from '../CollisionSystem'
import type { ClimbSystem } from '../ClimbSystem'

// ─── Public types ────────────────────────────────────────────────────────────

export interface InteractableSpec {
  id?: string
  kind: string
  /** World position; y is ground-snapped when omitted. */
  x: number
  z: number
  y?: number
  /** Initial state (defaults to the kind's initial state). */
  state?: string
  /** Hidden until revealed (Reveal). */
  hidden?: boolean
  /** Kind-specific data (item ids, linked ids, mover endpoints…). */
  data?: Record<string, any>
}

export interface Interactable {
  id: string
  kind: string
  state: string
  hidden: boolean
  data: Record<string, any>
  root: THREE.Group
  visual: THREE.Object3D | null
  /** Ground height under the object at spawn / after moves. */
  baseY: number
  /** Seconds until a temporary state reverts (Lift, Halt…). */
  revertTimer: number
  revertTo: string | null
  anim: { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number; arc: number; onDone?: () => void } | null
  popT: number
}

export interface FieldHooks {
  getPlayerPosition(): THREE.Vector3
  getPlayerFacing(): THREE.Vector3
  /** Give the player an item; returns false if the inventory refused it. */
  grantItem(itemId: string, qty: number): boolean
  /** Moves the player along an arc (Lash). */
  transportPlayer(to: THREE.Vector3, duration: number, arc: number): void
  isSandMode(): boolean
}

export interface ReactionOutcome {
  ok: boolean
  message: string
}

type ReactionFn = (inst: Interactable, sys: FieldInteractableSystem) => ReactionOutcome

interface ColliderDef {
  size: [number, number, number]
  /** Offset of the box centre from the object root (root sits on the ground). */
  offset?: [number, number, number]
  walkable?: boolean
  climbable?: boolean
}

interface StateDef {
  build: (inst: Interactable) => THREE.Object3D
  collider?: ColliderDef | ((inst: Interactable) => ColliderDef | null)
}

interface KindDef {
  label: string
  initial: string
  states: Record<string, StateDef>
  /** verb → reaction. `from` restricts the states in which the verb applies. */
  reactions: Record<string, { from?: string[]; run: ReactionFn; hint: string }>
  /** Called every frame (movers). */
  update?: (inst: Interactable, dt: number, sys: FieldInteractableSystem) => void
  /** Called whenever the state's visual is (re)applied (level-mesh look of env objects). */
  onState?: (inst: Interactable, sys: FieldInteractableSystem) => void
}

// ─── Visual helpers ──────────────────────────────────────────────────────────

const matCache = new Map<string, THREE.Material>()
function mat(color: number, opts: { emissive?: number; opacity?: number; rough?: number } = {}): THREE.Material {
  const key = `${color}|${opts.emissive ?? 0}|${opts.opacity ?? 1}|${opts.rough ?? 0.8}`
  let m = matCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color,
      emissive: opts.emissive ?? 0x000000,
      emissiveIntensity: opts.emissive ? 0.8 : 0,
      roughness: opts.rough ?? 0.8,
      transparent: (opts.opacity ?? 1) < 1,
      opacity: opts.opacity ?? 1,
    })
    matCache.set(key, m)
  }
  return m
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, y = 0): THREE.Mesh {
  const ms = new THREE.Mesh(geo, m)
  ms.position.y = y
  ms.castShadow = true
  ms.receiveShadow = true
  return ms
}

function group(...children: THREE.Object3D[]): THREE.Group {
  const g = new THREE.Group()
  for (const c of children) g.add(c)
  return g
}

const empty = (): THREE.Object3D => new THREE.Group()

function flame(scale = 1): THREE.Group {
  const outer = mesh(new THREE.ConeGeometry(0.55 * scale, 1.5 * scale, 8), mat(0xff6a00, { emissive: 0xff3300, opacity: 0.9 }), 0.75 * scale)
  const inner = mesh(new THREE.ConeGeometry(0.3 * scale, 1.0 * scale, 8), mat(0xffd34d, { emissive: 0xffaa00 }), 0.5 * scale)
  const g = group(outer, inner)
  g.userData.flicker = true
  return g
}

// ─── Kinds ───────────────────────────────────────────────────────────────────

const ok = (message: string): ReactionOutcome => ({ ok: true, message })
const fail = (message: string): ReactionOutcome => ({ ok: false, message })

function to(state: string, message: string): ReactionFn {
  return (inst, sys) => { sys.setState(inst, state); return ok(message) }
}

/** Verbs that set a leafless level tree on fire. */
export const FIRE_VERBS = ['blaze', 'parch', 'burst']

function burnTree(): ReactionFn {
  return (inst, sys) => {
    sys.setState(inst, 'burning')
    inst.revertTimer = inst.data.burnSeconds ?? 6
    inst.revertTo = 'charred'
    return ok('The dead tree catches fire.')
  }
}

/** Seconds a water ice block lasts before it starts to melt. */
export const ICE_BLOCK_SECONDS = 25
const ICE_MELT_SECONDS = 2
const ICE_SIZE: [number, number, number] = [1.6, 0.9, 1.6]
/** Ice block top sits this far above the water surface (root = surface). */
const ICE_TOP = 0.15

function iceBlock(): THREE.Object3D {
  return mesh(new THREE.BoxGeometry(...ICE_SIZE), mat(0xbfefff, { emissive: 0x3388aa, opacity: 0.88, rough: 0.12 }), ICE_TOP - ICE_SIZE[1] / 2)
}

export const INTERACTABLE_KINDS: Record<string, KindDef> = {
  // ── Level environment (EnvironmentActables wraps level meshes as these) ──
  'bare-tree': {
    label: 'Dead tree',
    initial: 'intact',
    states: {
      // The tree itself is the level mesh; the interactable only adds effects.
      intact: { build: empty },
      burning: {
        build: inst => {
          const h = inst.data.h ?? 5
          return group(
            flame(1.1).translateY(h * 0.15),
            flame(0.9).translateY(h * 0.42).translateX(0.4),
            flame(0.8).translateY(h * 0.62).translateX(-0.5),
            flame(0.6).translateY(h * 0.8).translateZ(0.4),
          )
        },
      },
      charred: { build: empty },
    },
    reactions: {
      ...Object.fromEntries(FIRE_VERBS.map(v => [v, { from: ['intact'], run: burnTree(), hint: 'set it on fire' }])),
      douse: { from: ['burning'], run: to('charred', 'The fire hisses out.'), hint: 'put out the fire' },
      growth: { from: ['charred'], run: to('intact', 'New bark creeps over the charred wood.'), hint: 'heal the burnt wood' },
    },
    onState: (inst, sys) => sys.envLook?.(inst),
  },

  /** A spot on open water (spawned while aiming). Frost turns it into a walkable ice block that melts. */
  'water-spot': {
    label: 'Water',
    initial: 'water',
    states: {
      water: { build: empty },
      ice: {
        build: iceBlock,
        collider: { size: ICE_SIZE, offset: [0, ICE_TOP - ICE_SIZE[1] / 2, 0], walkable: true },
      },
      melting: {
        build: iceBlock,
        collider: { size: ICE_SIZE, offset: [0, ICE_TOP - ICE_SIZE[1] / 2, 0], walkable: true },
      },
    },
    reactions: {
      frost: {
        from: ['water'],
        run: (inst, sys) => {
          sys.setState(inst, 'ice')
          inst.revertTimer = inst.data.iceSeconds ?? ICE_BLOCK_SECONDS
          inst.revertTo = 'melting'
          return ok('The water freezes into a block of ice.')
        },
        hint: 'freeze a block of ice',
      },
      blaze: { from: ['ice'], run: to('melting', 'The ice begins to melt.'), hint: 'melt the ice' },
      parch: { from: ['ice'], run: to('melting', 'The ice begins to melt.'), hint: 'melt the ice' },
    },
    onState: inst => {
      if (inst.state === 'melting') { inst.popT = 1; inst.data.meltT = 0 }
    },
    update: (inst, dt, sys) => {
      if (inst.state !== 'melting' || !inst.visual) return
      const t = (inst.data.meltT = (inst.data.meltT ?? 0) + dt) / ICE_MELT_SECONDS
      const k = Math.max(0.05, 1 - t)
      inst.visual.scale.set(0.6 + 0.4 * k, k, 0.6 + 0.4 * k)
      if (t >= 1) sys.remove(inst.id)
    },
  },

  // ── Terrain transformation ────────────────────────────────────────────────
  puddle: {
    label: 'Puddle',
    initial: 'water',
    states: {
      water: { build: () => mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.06, 20), mat(0x2f7fd8, { opacity: 0.75, rough: 0.1 }), 0.03) },
      ice: {
        build: () => mesh(new THREE.CylinderGeometry(0.75, 0.9, 1.6, 6), mat(0xbfefff, { emissive: 0x3388aa, opacity: 0.85, rough: 0.15 }), 0.8),
        collider: { size: [1.6, 1.6, 1.6], offset: [0, 0.8, 0], walkable: true, climbable: true },
      },
      dry: { build: () => mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.03, 20), mat(0x5a4632), 0.015) },
    },
    reactions: {
      frost: { from: ['water'], run: to('ice', 'The puddle freezes into an ice pillar.'), hint: 'freeze into a pillar' },
      parch: { from: ['water', 'ice'], run: to('dry', 'The water evaporates.'), hint: 'evaporate' },
      douse: { from: ['dry'], run: to('water', 'Rain refills the puddle.'), hint: 'refill' },
      blaze: { from: ['ice'], run: to('water', 'The ice melts.'), hint: 'melt' },
    },
  },

  fire: {
    label: 'Fire',
    initial: 'burning',
    states: {
      burning: { build: () => flame(1.2), collider: { size: [1.4, 1.8, 1.4], offset: [0, 0.9, 0] } },
      out: { build: () => mesh(new THREE.CylinderGeometry(0.6, 0.7, 0.15, 8), mat(0x2b2b2b), 0.07) },
    },
    reactions: {
      douse: { from: ['burning'], run: (inst, sys) => sys.clearAndUncover(inst, 'out', 'The flames hiss and die.'), hint: 'extinguish' },
      blaze: {
        from: ['burning'],
        run: (inst, sys) => {
          const target = sys.findNearestOfKind(inst.root.position, ['brambles', 'fire'], 10, inst.id, ['intact', 'out'])
          if (!target) return fail('The flame rises, but there is nothing nearby to catch.')
          sys.launchFlame(inst, target)
          return ok(`The flame leaps toward the ${INTERACTABLE_KINDS[target.kind].label.toLowerCase()}.`)
        },
        hint: 'redirect onto something flammable',
      },
    },
  },

  brambles: {
    label: 'Brambles',
    initial: 'intact',
    states: {
      intact: {
        build: () => group(
          mesh(new THREE.IcosahedronGeometry(0.9, 0), mat(0x3b4a1c), 0.8),
          mesh(new THREE.IcosahedronGeometry(0.7, 0), mat(0x2d3a14), 0.9).translateX(0.8),
          mesh(new THREE.IcosahedronGeometry(0.7, 0), mat(0x2d3a14), 0.9).translateX(-0.8),
        ),
        collider: { size: [3, 1.8, 1.2], offset: [0, 0.9, 0] },
      },
      burning: { build: () => group(flame(1), flame(0.8).translateX(0.8), flame(0.8).translateX(-0.8)) },
      ash: { build: () => mesh(new THREE.BoxGeometry(2.6, 0.05, 1), mat(0x222222), 0.03) },
    },
    reactions: {},
  },

  sprout: {
    label: 'Sprout',
    initial: 'sprout',
    states: {
      sprout: { build: () => mesh(new THREE.ConeGeometry(0.18, 0.5, 6), mat(0x55c140, { emissive: 0x113300 }), 0.25) },
      vine: {
        build: inst => {
          const h = inst.data.height ?? 2
          const stalk = mesh(new THREE.CylinderGeometry(0.35, 0.45, h, 8), mat(0x3e8e2b), h / 2)
          const top = mesh(new THREE.SphereGeometry(0.55, 8, 6), mat(0x4fae38), h)
          return group(stalk, top)
        },
        collider: inst => {
          const h = inst.data.height ?? 2
          return { size: [1, h, 1], offset: [0, h / 2, 0], walkable: true, climbable: true }
        },
      },
    },
    reactions: {
      growth: { from: ['sprout'], run: to('vine', 'The sprout surges into a sturdy vine. (Climb: L)'), hint: 'grow a climbable vine' },
    },
  },

  'cracked-wall': {
    label: 'Cracked wall',
    initial: 'intact',
    states: {
      intact: {
        build: () => group(
          mesh(new THREE.BoxGeometry(3, 2.6, 0.6), mat(0x8a8178), 1.3),
          mesh(new THREE.BoxGeometry(0.08, 1.8, 0.62), mat(0x222222), 1.3).rotateZ(0.35),
        ),
        collider: { size: [3, 2.6, 0.6], offset: [0, 1.3, 0] },
      },
      rubble: {
        build: () => group(
          mesh(new THREE.DodecahedronGeometry(0.3), mat(0x8a8178), 0.2).translateX(-0.8),
          mesh(new THREE.DodecahedronGeometry(0.25), mat(0x7a7168), 0.15).translateX(0.6),
          mesh(new THREE.DodecahedronGeometry(0.2), mat(0x8a8178), 0.12).translateZ(0.4),
        ),
      },
    },
    reactions: {
      burst: { from: ['intact'], run: (inst, sys) => sys.clearAndUncover(inst, 'rubble', 'The cracked wall blows apart!'), hint: 'blow apart' },
    },
  },

  boulder: {
    label: 'Boulder',
    initial: 'whole',
    states: {
      whole: {
        build: () => mesh(new THREE.DodecahedronGeometry(1.3, 0), mat(0x6f6a64), 1.2),
        collider: { size: [2.4, 2.4, 2.4], offset: [0, 1.2, 0] },
      },
      dust: { build: () => mesh(new THREE.CylinderGeometry(1.3, 1.5, 0.12, 10), mat(0x9b9389), 0.06) },
    },
    reactions: {
      grind: { from: ['whole'], run: (inst, sys) => sys.clearAndUncover(inst, 'dust', 'The boulder is ground to dust.'), hint: 'pulverize' },
    },
  },

  // ── Object manipulation ───────────────────────────────────────────────────
  'heavy-stone': {
    label: 'Heavy stone',
    initial: 'grounded',
    states: {
      grounded: {
        build: () => mesh(new THREE.BoxGeometry(2, 1.6, 2), mat(0x5e5850), 0.8),
        collider: { size: [2, 1.6, 2], offset: [0, 0.8, 0] },
      },
      raised: {
        build: () => mesh(new THREE.BoxGeometry(2, 1.6, 2), mat(0x7e776c, { emissive: 0x222244 }), 3.4),
        // Collider lifted above head height — the player walks underneath.
        collider: { size: [2, 1.6, 2], offset: [0, 3.4, 0] },
      },
    },
    reactions: {
      lift: {
        from: ['grounded'],
        run: (inst, sys) => {
          sys.setState(inst, 'raised')
          inst.revertTimer = inst.data.liftSeconds ?? 12
          inst.revertTo = 'grounded'
          return ok('The stone rises into the air.')
        },
        hint: 'raise it to pass beneath',
      },
    },
  },

  block: {
    label: 'Stone block',
    initial: 'idle',
    states: {
      idle: {
        build: () => mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), mat(0x9c8f7a), 0.7),
        collider: { size: [1.4, 1.4, 1.4], offset: [0, 0.7, 0], walkable: true, climbable: true },
      },
    },
    reactions: {
      move: { run: (inst, sys) => sys.pushFromPlayer(inst, inst.data.step ?? 1.5), hint: 'push' },
      force: { run: (inst, sys) => sys.pushFromPlayer(inst, (inst.data.step ?? 1.5) * 2), hint: 'knock it away' },
      tremor: { run: (inst, sys) => sys.pushRandom(inst, 0.75), hint: 'shake it loose' },
    },
  },

  crate: {
    label: 'Light crate',
    initial: 'resting',
    states: {
      resting: {
        build: () => mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), mat(0xa0703a), 0.35),
        collider: { size: [0.7, 0.7, 0.7], offset: [0, 0.35, 0] },
      },
      carried: { build: () => mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), mat(0xc08a4a, { emissive: 0x221100 }), 0.35) },
    },
    reactions: {
      carry: { from: ['resting'], run: (inst, sys) => sys.pickUp(inst), hint: 'pick up' },
      move: { from: ['resting'], run: (inst, sys) => sys.pushFromPlayer(inst, 1.5), hint: 'push' },
      tremor: { from: ['resting'], run: (inst, sys) => sys.pushRandom(inst, 0.6), hint: 'shake it loose' },
    },
  },

  pillar: {
    label: 'Pillar',
    initial: 'raised',
    states: {
      raised: {
        build: () => mesh(new THREE.CylinderGeometry(0.5, 0.5, 2.2, 10), mat(0x8c7b66), 1.1),
        collider: { size: [1, 2.2, 1], offset: [0, 1.1, 0] },
      },
      sunk: {
        build: () => mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 10), mat(0x8c7b66), 0.15),
        collider: { size: [1, 0.3, 1], offset: [0, 0.15, 0], walkable: true },
      },
    },
    reactions: {
      pound: { from: ['raised'], run: to('sunk', 'The pillar is driven into the ground.'), hint: 'drive into the ground' },
      force: { from: ['raised'], run: to('sunk', 'The force wave slams the pillar down.'), hint: 'knock down' },
    },
  },

  'item-orb': {
    label: 'Distant item',
    initial: 'floating',
    states: {
      floating: { build: () => mesh(new THREE.OctahedronGeometry(0.28), mat(0xffe066, { emissive: 0xaa8800 }), 0.9) },
      taken: { build: empty },
    },
    reactions: {
      catch: { from: ['floating'], run: (inst, sys) => sys.catchToPlayer(inst), hint: 'pull it to you' },
      whirlwind: { from: ['floating'], run: (inst, sys) => sys.catchToPlayer(inst), hint: 'blow it to you' },
    },
  },

  'pressure-plate': {
    label: 'Pressure plate',
    initial: 'up',
    states: {
      up: { build: () => mesh(new THREE.BoxGeometry(1.4, 0.15, 1.4), mat(0xb06030), 0.075) },
      down: { build: () => mesh(new THREE.BoxGeometry(1.4, 0.05, 1.4), mat(0x50c060, { emissive: 0x114411 }), 0.025) },
    },
    reactions: {},
  },

  switch: {
    label: 'Switch',
    initial: 'off',
    states: {
      off: { build: () => group(mesh(new THREE.BoxGeometry(0.5, 1, 0.3), mat(0x555555), 0.5), mesh(new THREE.SphereGeometry(0.18), mat(0xaa2222, { emissive: 0x440000 }), 1.1)) },
      on: { build: () => group(mesh(new THREE.BoxGeometry(0.5, 1, 0.3), mat(0x555555), 0.5), mesh(new THREE.SphereGeometry(0.18), mat(0x22dd44, { emissive: 0x00aa22 }), 1.1)) },
    },
    reactions: {
      force: {
        from: ['off'],
        run: (inst, sys) => { sys.setState(inst, 'on'); sys.trigger(inst); return ok('The force wave strikes the switch. Click!') },
        hint: 'strike from afar',
      },
      move: {
        from: ['off'],
        run: (inst, sys) => { sys.setState(inst, 'on'); sys.trigger(inst); return ok('You throw the switch.') },
        hint: 'throw the switch',
      },
    },
  },

  gate: {
    label: 'Gate',
    initial: 'closed',
    states: {
      closed: {
        build: () => group(
          ...[-1, -0.5, 0, 0.5, 1].map(x => mesh(new THREE.BoxGeometry(0.12, 2.4, 0.12), mat(0x3a3a44, { rough: 0.4 }), 1.2).translateX(x)),
          mesh(new THREE.BoxGeometry(2.4, 0.15, 0.15), mat(0x3a3a44), 2.3),
        ),
        collider: { size: [2.4, 2.4, 0.4], offset: [0, 1.2, 0] },
      },
      open: { build: () => mesh(new THREE.BoxGeometry(2.4, 0.15, 0.15), mat(0x3a3a44), 2.3) },
    },
    reactions: {},
  },

  'shaky-tree': {
    label: 'Fruit tree',
    initial: 'laden',
    states: {
      laden: {
        build: () => group(
          mesh(new THREE.CylinderGeometry(0.2, 0.3, 2.2, 8), mat(0x6b4a2b), 1.1),
          mesh(new THREE.SphereGeometry(1.1, 10, 8), mat(0x2f7a2f), 2.6),
          mesh(new THREE.SphereGeometry(0.15), mat(0xff3b3b, { emissive: 0x440000 }), 2.1).translateX(0.7),
        ),
        collider: { size: [0.8, 2.2, 0.8], offset: [0, 1.1, 0] },
      },
      shaken: {
        build: () => group(
          mesh(new THREE.CylinderGeometry(0.2, 0.3, 2.2, 8), mat(0x6b4a2b), 1.1),
          mesh(new THREE.SphereGeometry(1.1, 10, 8), mat(0x2f7a2f), 2.6),
        ),
        collider: { size: [0.8, 2.2, 0.8], offset: [0, 1.1, 0] },
      },
    },
    reactions: {
      tremor: {
        from: ['laden'],
        run: (inst, sys) => {
          sys.setState(inst, 'shaken')
          const p = inst.root.position
          sys.spawn({ kind: 'item-orb', x: p.x + 1.4, z: p.z + 0.4, data: { item: inst.data.item ?? 'potion', qty: 1 } })
          return ok('Something drops from the branches.')
        },
        hint: 'shake loose its fruit',
      },
    },
  },

  // ── Environmental control ─────────────────────────────────────────────────
  'leaf-pile': {
    label: 'Leaf pile',
    initial: 'pile',
    states: {
      pile: { build: () => mesh(new THREE.SphereGeometry(1.1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xb5651d), 0) },
      scattered: { build: empty },
    },
    reactions: {
      whirlwind: { from: ['pile'], run: (inst, sys) => sys.clearAndUncover(inst, 'scattered', 'The leaves scatter on the wind.'), hint: 'disperse' },
      cyclone: { from: ['pile'], run: (inst, sys) => sys.clearAndUncover(inst, 'scattered', 'The leaves are swept away.'), hint: 'sweep away' },
    },
  },

  weeds: {
    label: 'Weeds',
    initial: 'overgrown',
    states: {
      overgrown: {
        build: () => group(
          ...[[-0.5, 0], [0.4, 0.3], [0, -0.5], [0.5, -0.3], [-0.4, 0.45]].map(([x, z]) =>
            mesh(new THREE.ConeGeometry(0.25, 1.2, 5), mat(0x4c7a2a), 0.6).translateX(x).translateZ(z)),
        ),
        collider: { size: [1.6, 1.2, 1.6], offset: [0, 0.6, 0] },
      },
      cleared: { build: empty },
    },
    reactions: {
      cyclone: { from: ['overgrown'], run: (inst, sys) => sys.clearAndUncover(inst, 'cleared', 'The weeds are torn away.'), hint: 'clear' },
      whirlwind: { from: ['overgrown'], run: (inst, sys) => sys.clearAndUncover(inst, 'cleared', 'The weeds are blown flat.'), hint: 'clear' },
    },
  },

  mover: {
    label: 'Moving platform',
    initial: 'moving',
    states: {
      moving: {
        build: () => mesh(new THREE.BoxGeometry(2, 0.4, 2), mat(0x7f6a50), 0.2),
        collider: { size: [2, 0.4, 2], offset: [0, 0.2, 0], walkable: true },
      },
      halted: {
        build: () => mesh(new THREE.BoxGeometry(2, 0.4, 2), mat(0x7f9ac0, { emissive: 0x223355 }), 0.2),
        collider: { size: [2, 0.4, 2], offset: [0, 0.2, 0], walkable: true },
      },
    },
    reactions: {
      halt: {
        from: ['moving'],
        run: (inst, sys) => {
          sys.setState(inst, 'halted')
          inst.revertTimer = inst.data.haltSeconds ?? 8
          inst.revertTo = 'moving'
          return ok('Time stops around the platform.')
        },
        hint: 'stop it in place',
      },
    },
    update: (inst, dt, sys) => {
      if (inst.state !== 'moving') return
      const a = inst.data.a as [number, number, number] | undefined
      const b = inst.data.b as [number, number, number] | undefined
      if (!a || !b) return
      inst.data.phase = ((inst.data.phase ?? 0) + dt / (inst.data.period ?? 6)) % 1
      const t = 0.5 - 0.5 * Math.cos(inst.data.phase * Math.PI * 2)
      inst.root.position.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
      sys.syncCollider(inst)
    },
  },

  // ── Traversal ─────────────────────────────────────────────────────────────
  'lash-anchor': {
    label: 'Rope anchor',
    initial: 'bare',
    states: {
      bare: { build: () => group(mesh(new THREE.CylinderGeometry(0.15, 0.2, 1.6, 8), mat(0x6b4a2b), 0.8), mesh(new THREE.TorusGeometry(0.22, 0.05, 6, 12), mat(0xcccc99), 1.5)) },
      tied: { build: () => group(mesh(new THREE.CylinderGeometry(0.15, 0.2, 1.6, 8), mat(0x6b4a2b), 0.8), mesh(new THREE.TorusGeometry(0.22, 0.05, 6, 12), mat(0xffdd66, { emissive: 0x664400 }), 1.5)) },
    },
    reactions: {
      lash: { run: (inst, sys) => sys.lashTo(inst), hint: 'tie a rope and cross' },
    },
  },

  'sand-patch': {
    label: 'Deep sand',
    initial: 'sand',
    states: {
      sand: { build: inst => mesh(new THREE.CylinderGeometry(inst.data.radius ?? 4, inst.data.radius ?? 4, 0.04, 24), mat(0xd9c17a, { opacity: 0.85 }), 0.02) },
    },
    reactions: {},
  },

  'sand-gate': {
    label: 'Sand gate',
    initial: 'closed',
    states: {
      // Low wall with a gap at the base that only a sand-dweller can pass.
      closed: {
        build: () => mesh(new THREE.BoxGeometry(3, 1.6, 0.6), mat(0xb59a5a), 0.8),
        collider: (_inst) => ({ size: [3, 1.6, 0.6], offset: [0, 0.8, 0] }),
      },
    },
    reactions: {},
  },

  'teleport-pad': {
    label: 'Teleport point',
    initial: 'dormant',
    states: {
      dormant: { build: () => mesh(new THREE.TorusGeometry(0.9, 0.08, 8, 24).rotateX(Math.PI / 2), mat(0x7a5cff, { opacity: 0.6 }), 0.1) },
      attuned: { build: () => mesh(new THREE.TorusGeometry(0.9, 0.1, 8, 24).rotateX(Math.PI / 2), mat(0xb7a4ff, { emissive: 0x5533ff }), 0.1) },
    },
    reactions: {},
  },

  'dig-spot': {
    label: 'Soft ground',
    initial: 'soft',
    states: {
      soft: { build: () => mesh(new THREE.SphereGeometry(0.6, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(0x7a5a3a), 0) },
      dug: { build: () => mesh(new THREE.CylinderGeometry(0.6, 0.4, 0.05, 12), mat(0x2a1c10), 0.02) },
    },
    reactions: {
      scoop: {
        from: ['soft'],
        run: (inst, sys) => {
          sys.setState(inst, 'dug')
          const item = inst.data.item ?? 'gold_coin'
          const qty = inst.data.qty ?? 1
          return sys.hooks.grantItem(item, qty) ? ok(`You dig up ${qty}× ${item}.`) : ok('You dig, but find nothing you can carry.')
        },
        hint: 'dig',
      },
    },
  },
}

// ─── System ──────────────────────────────────────────────────────────────────

let autoId = 0

export class FieldInteractableSystem {
  readonly hooks: FieldHooks
  private scene: THREE.Scene
  private collision: CollisionSystem
  private climb: ClimbSystem | null
  private items = new Map<string, Interactable>()
  private carried: Interactable | null = null
  private flames: Array<{ mesh: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t: number; target: Interactable }> = []
  private ropes: THREE.Line[] = []
  private revealTimers = new Map<string, number>()
  private sandGatesOpen = false
  private time = 0

  /**
   * Level-mesh appearance for environment kinds (bare-tree charred / normal),
   * set by EnvironmentActables.
   */
  envLook: ((inst: Interactable) => void) | null = null

  constructor(scene: THREE.Scene, collision: CollisionSystem, climb: ClimbSystem | null, hooks: FieldHooks) {
    this.scene = scene
    this.collision = collision
    this.climb = climb
    this.hooks = hooks
  }

  // ── Registry ──────────────────────────────────────────────────────────────

  spawn(spec: InteractableSpec): Interactable {
    const kind = INTERACTABLE_KINDS[spec.kind]
    if (!kind) throw new Error(`Unknown interactable kind "${spec.kind}"`)
    const id = spec.id ?? `${spec.kind}-${++autoId}`
    if (this.items.has(id)) this.remove(id)

    const baseY = spec.y ?? this.collision.getGroundHeight(spec.x, spec.z)
    const root = new THREE.Group()
    root.name = `interactable:${id}`
    root.position.set(spec.x, baseY, spec.z)
    root.userData = { interactableId: id }
    this.scene.add(root)

    const inst: Interactable = {
      id, kind: spec.kind, state: spec.state ?? kind.initial, hidden: !!spec.hidden,
      data: { ...(spec.data ?? {}) }, root, visual: null, baseY,
      revertTimer: 0, revertTo: null, anim: null, popT: 1,
    }
    this.items.set(id, inst)
    this.applyState(inst, false)
    return inst
  }

  spawnMany(specs: InteractableSpec[]): Interactable[] {
    return specs.map(s => this.spawn(s))
  }

  remove(id: string): void {
    const inst = this.items.get(id)
    if (!inst) return
    this.dropCollider(inst)
    this.scene.remove(inst.root)
    this.items.delete(id)
    if (this.carried === inst) this.carried = null
  }

  clear(): void {
    for (const id of [...this.items.keys()]) this.remove(id)
    for (const r of this.ropes) this.scene.remove(r)
    this.ropes = []
    for (const f of this.flames) this.scene.remove(f.mesh)
    this.flames = []
  }

  get(id: string): Interactable | undefined {
    return this.items.get(id)
  }

  all(): Interactable[] {
    return [...this.items.values()]
  }

  // ── Queries used by AbilitySystem ─────────────────────────────────────────

  /** Can `verb` act on this interactable right now? */
  reacts(inst: Interactable, verb: string): boolean {
    if (inst.hidden || inst === this.carried) return false
    const r = INTERACTABLE_KINDS[inst.kind].reactions[verb]
    return !!r && (!r.from || r.from.includes(inst.state))
  }

  hintFor(inst: Interactable, verb: string): string | null {
    return this.reacts(inst, verb) ? INTERACTABLE_KINDS[inst.kind].reactions[verb].hint : null
  }

  labelOf(inst: Interactable): string {
    return INTERACTABLE_KINDS[inst.kind].label
  }

  /**
   * Best target for a verb: in range, reacting, preferring objects in front
   * of the caster (within ~75°) and then distance.
   */
  findTarget(verb: string, origin: THREE.Vector3, facing: THREE.Vector3, range: number): Interactable | null {
    let best: Interactable | null = null
    let bestScore = Infinity
    for (const inst of this.items.values()) {
      if (!this.reacts(inst, verb)) continue
      const dx = inst.root.position.x - origin.x
      const dz = inst.root.position.z - origin.z
      const dist = Math.hypot(dx, dz)
      if (dist > range) continue
      const dot = dist > 0.01 ? (dx * facing.x + dz * facing.z) / dist : 1
      if (dot < 0.25 && dist > 2.5) continue
      const score = dist * (1.6 - dot)
      if (score < bestScore) { bestScore = score; best = inst }
    }
    return best
  }

  /**
   * Every interactable `verb` can act on within range, best first (in front of
   * the caster, then near) — the candidates of field target mode.
   */
  findCandidates(verb: string, origin: THREE.Vector3, facing: THREE.Vector3, range: number, max = 10): Interactable[] {
    const scored: Array<{ inst: Interactable; score: number }> = []
    for (const inst of this.items.values()) {
      if (!this.reacts(inst, verb)) continue
      const dx = inst.root.position.x - origin.x
      const dz = inst.root.position.z - origin.z
      const dist = Math.hypot(dx, dz)
      if (dist > range) continue
      const dot = dist > 0.01 ? (dx * facing.x + dz * facing.z) / dist : 1
      scored.push({ inst, score: dist * (1.6 - dot) })
    }
    return scored.sort((a, b) => a.score - b.score).slice(0, max).map(e => e.inst)
  }

  /** All reacting interactables within range (area verbs). */
  findInRadius(verb: string, origin: THREE.Vector3, range: number): Interactable[] {
    return this.all().filter(i => this.reacts(i, verb) && i.root.position.distanceTo(origin) <= range)
  }

  react(inst: Interactable, verb: string): ReactionOutcome {
    if (!this.reacts(inst, verb)) return fail('Nothing happens.')
    return INTERACTABLE_KINDS[inst.kind].reactions[verb].run(inst, this)
  }

  findNearestOfKind(origin: THREE.Vector3, kinds: string[], range: number, exceptId?: string, states?: string[]): Interactable | null {
    let best: Interactable | null = null
    let bestD = range
    for (const inst of this.items.values()) {
      if (inst.id === exceptId || inst.hidden || !kinds.includes(inst.kind)) continue
      if (states && !states.includes(inst.state)) continue
      const d = inst.root.position.distanceTo(origin)
      if (d <= bestD) { bestD = d; best = inst }
    }
    return best
  }

  // ── State machine ─────────────────────────────────────────────────────────

  setState(inst: Interactable, state: string): void {
    if (!INTERACTABLE_KINDS[inst.kind].states[state]) return
    inst.state = state
    inst.revertTimer = 0
    inst.revertTo = null
    this.applyState(inst, true)
  }

  private applyState(inst: Interactable, pop: boolean): void {
    const kind = INTERACTABLE_KINDS[inst.kind]
    const def = kind.states[inst.state]
    if (inst.visual) inst.root.remove(inst.visual)
    inst.visual = def.build(inst)
    inst.root.add(inst.visual)
    inst.root.visible = !inst.hidden
    inst.popT = pop ? 0 : 1
    this.syncCollider(inst)
    kind.onState?.(inst, this)
  }

  private colliderDef(inst: Interactable): ColliderDef | null {
    if (inst.hidden || inst === this.carried) return null
    if (inst.kind === 'sand-gate' && this.sandGatesOpen) return null
    const c = INTERACTABLE_KINDS[inst.kind].states[inst.state].collider
    if (!c) return null
    return typeof c === 'function' ? c(inst) : c
  }

  /** Re-registers the collider (and climb box) at the object's current transform. */
  syncCollider(inst: Interactable): void {
    this.dropCollider(inst)
    const c = this.colliderDef(inst)
    if (!c) return
    const [w, h, d] = c.size
    const [ox, oy, oz] = c.offset ?? [0, h / 2, 0]
    const centre = inst.root.position.clone().add(new THREE.Vector3(ox, oy, oz))
    const half = new THREE.Vector3(w / 2, h / 2, d / 2)
    const box = new THREE.Box3(centre.clone().sub(half), centre.clone().add(half))
    this.collision.registerWallCollider({ id: `ia:${inst.id}`, box, walkable: !!c.walkable })
    if (c.climbable) this.climb?.addBox(`ia:${inst.id}`, centre, new THREE.Vector3(w, h, d))
  }

  private dropCollider(inst: Interactable): void {
    this.collision.unregisterWallCollider(`ia:${inst.id}`)
    this.climb?.removeBox(`ia:${inst.id}`)
  }

  /** Fires the `opens` link of switches / plates. */
  trigger(source: Interactable): void {
    const targetId = source.data.opens as string | undefined
    if (!targetId) return
    const target = this.items.get(targetId)
    if (target && INTERACTABLE_KINDS[target.kind].states.open) this.setState(target, 'open')
  }

  // ── Behaviours used by reactions ──────────────────────────────────────────

  /** Push along the dominant player→object axis. */
  pushFromPlayer(inst: Interactable, distance: number): ReactionOutcome {
    const p = this.hooks.getPlayerPosition()
    const dx = inst.root.position.x - p.x
    const dz = inst.root.position.z - p.z
    const dir = Math.abs(dx) > Math.abs(dz) ? new THREE.Vector3(Math.sign(dx), 0, 0) : new THREE.Vector3(0, 0, Math.sign(dz) || 1)
    return this.displace(inst, dir.multiplyScalar(distance), `The ${this.labelOf(inst).toLowerCase()} slides.`)
  }

  pushRandom(inst: Interactable, distance: number): ReactionOutcome {
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    const [x, z] = dirs[Math.floor(Math.random() * dirs.length)]
    return this.displace(inst, new THREE.Vector3(x * distance, 0, z * distance), `The ${this.labelOf(inst).toLowerCase()} shakes loose.`)
  }

  private displace(inst: Interactable, delta: THREE.Vector3, message: string): ReactionOutcome {
    const target = inst.root.position.clone().add(delta)
    this.dropCollider(inst)
    const ground = this.collision.getGroundHeight(target.x, target.z)
    const c = this.colliderDef(inst)
    let blocked = Math.abs(ground - inst.baseY) > 0.6
    if (!blocked && c) {
      const [w, h, d] = c.size
      const box = new THREE.Box3(
        new THREE.Vector3(target.x - w / 2 + 0.05, ground + 0.1, target.z - d / 2 + 0.05),
        new THREE.Vector3(target.x + w / 2 - 0.05, ground + h - 0.05, target.z + d / 2 - 0.05),
      )
      blocked = this.collision.getWallColliders().some(wc => wc.box.intersectsBox(box))
    }
    if (blocked) {
      this.syncCollider(inst)
      return fail(`The ${this.labelOf(inst).toLowerCase()} won't budge that way.`)
    }
    target.y = ground
    inst.baseY = ground
    this.animate(inst, target, 0.35, 0, () => this.afterMove(inst))
    return ok(message)
  }

  private afterMove(inst: Interactable): void {
    this.syncCollider(inst)
    this.checkPlates()
  }

  /** Pressure plates go down while a block/crate rests on them. */
  checkPlates(): void {
    const weights = this.all().filter(i => (i.kind === 'block' || i.kind === 'crate') && i !== this.carried)
    for (const plate of this.all().filter(i => i.kind === 'pressure-plate')) {
      const pressed = weights.some(w =>
        Math.abs(w.root.position.x - plate.root.position.x) < 0.9 &&
        Math.abs(w.root.position.z - plate.root.position.z) < 0.9)
      if (pressed && plate.state === 'up') {
        this.setState(plate, 'down')
        this.trigger(plate)
      }
    }
  }

  pickUp(inst: Interactable): ReactionOutcome {
    if (this.carried) return fail('Your hands are full.')
    this.carried = inst
    this.setState(inst, 'carried')
    return ok(`You lift the ${this.labelOf(inst).toLowerCase()}. Cast Carry again to set it down.`)
  }

  getCarried(): Interactable | null {
    return this.carried
  }

  /** Set the carried object down in front of the player. */
  putDown(): ReactionOutcome {
    const inst = this.carried
    if (!inst) return fail('You are not carrying anything.')
    const p = this.hooks.getPlayerPosition()
    const f = this.hooks.getPlayerFacing()
    const x = p.x + f.x * 1.3
    const z = p.z + f.z * 1.3
    this.carried = null
    const ground = this.collision.getGroundHeight(x, z)
    inst.root.position.set(x, ground, z)
    inst.baseY = ground
    this.setState(inst, 'resting')
    this.checkPlates()
    return ok(`You set down the ${this.labelOf(inst).toLowerCase()}.`)
  }

  catchToPlayer(inst: Interactable): ReactionOutcome {
    const p = this.hooks.getPlayerPosition()
    const item = inst.data.item ?? 'potion'
    const qty = inst.data.qty ?? 1
    this.animate(inst, new THREE.Vector3(p.x, p.y - 0.4, p.z), 0.5, 0.8, () => {
      this.hooks.grantItem(item, qty)
      this.setState(inst, 'taken')
    })
    return ok(`The ${item} flies into your hands.`)
  }

  /** Clears vegetation and un-hides whatever it was concealing (`data.hides`). */
  clearAndUncover(inst: Interactable, state: string, message: string): ReactionOutcome {
    this.setState(inst, state)
    const hid = inst.data.hides as string | undefined
    const hidden = hid ? this.items.get(hid) : undefined
    if (hidden?.hidden) {
      this.setHidden(hidden, false)
      return ok(`${message} Something was underneath!`)
    }
    return ok(message)
  }

  launchFlame(from: Interactable, target: Interactable): void {
    const m = flame(0.6)
    const start = from.root.position.clone().add(new THREE.Vector3(0, 1.2, 0))
    m.position.copy(start)
    this.scene.add(m)
    this.flames.push({ mesh: m, from: start, to: target.root.position.clone().add(new THREE.Vector3(0, 0.8, 0)), t: 0, target })
  }

  lashTo(anchor: Interactable): ReactionOutcome {
    const other = anchor.data.link ? this.items.get(anchor.data.link) : undefined
    if (!other) return fail('The rope has nowhere to go.')
    this.setState(anchor, 'tied')
    this.setState(other, 'tied')
    const a = anchor.root.position.clone().add(new THREE.Vector3(0, 1.5, 0))
    const b = other.root.position.clone().add(new THREE.Vector3(0, 1.5, 0))
    if (!anchor.data.roped) {
      const pts: THREE.Vector3[] = []
      for (let i = 0; i <= 16; i++) {
        const t = i / 16
        pts.push(a.clone().lerp(b, t).add(new THREE.Vector3(0, -Math.sin(t * Math.PI) * 0.6, 0)))
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xe8d9a0 }))
      this.scene.add(line)
      this.ropes.push(line)
      anchor.data.roped = other.data.roped = true
    }
    const p = this.hooks.getPlayerPosition()
    const near = p.distanceTo(anchor.root.position) <= p.distanceTo(other.root.position) ? other : anchor
    const dest = near.root.position.clone()
    const back = near.root.position.clone().sub(near === other ? anchor.root.position : other.root.position).setY(0).normalize()
    dest.addScaledVector(back, 1.2)
    dest.y = this.collision.getGroundHeight(dest.x, dest.z) + 0.95
    this.hooks.transportPlayer(dest, 1.1, 1.5)
    return ok('You swing across on the rope.')
  }

  // ── Global field effects ──────────────────────────────────────────────────

  setHidden(inst: Interactable, hidden: boolean): void {
    inst.hidden = hidden
    inst.root.visible = !hidden
    if (!hidden) inst.popT = 0
    this.syncCollider(inst)
  }

  /** Reveal hidden interactables in range. `temporary` ones re-hide after `duration`. */
  reveal(origin: THREE.Vector3, range: number, duration: number): number {
    let n = 0
    for (const inst of this.items.values()) {
      if (!inst.hidden || inst.root.position.distanceTo(origin) > range) continue
      this.setHidden(inst, false)
      if (inst.data.temporary) this.revealTimers.set(inst.id, duration)
      n++
    }
    return n
  }

  setSandGatesOpen(open: boolean): void {
    if (this.sandGatesOpen === open) return
    this.sandGatesOpen = open
    for (const g of this.all().filter(i => i.kind === 'sand-gate')) this.syncCollider(g)
  }

  isInSandArea(pos: THREE.Vector3): boolean {
    return this.all().some(i => i.kind === 'sand-patch' &&
      Math.hypot(i.root.position.x - pos.x, i.root.position.z - pos.z) <= (i.data.radius ?? 4))
  }

  getTeleportPads(): Interactable[] {
    return this.all().filter(i => i.kind === 'teleport-pad')
  }

  // ── Per-frame ─────────────────────────────────────────────────────────────

  update(dt: number): void {
    this.time += dt
    const player = this.hooks.getPlayerPosition()

    for (const inst of this.items.values()) {
      const kind = INTERACTABLE_KINDS[inst.kind]
      kind.update?.(inst, dt, this)

      if (inst.revertTo && inst.revertTimer > 0) {
        inst.revertTimer -= dt
        if (inst.revertTimer <= 0) {
          const back = inst.revertTo
          // Don't drop a lifted stone onto the player.
          if (inst.kind === 'heavy-stone' && Math.hypot(player.x - inst.root.position.x, player.z - inst.root.position.z) < 1.8) {
            inst.revertTimer = 0.5
          } else {
            this.setState(inst, back)
          }
        }
      }

      if (inst.popT < 1 && inst.visual) {
        inst.popT = Math.min(1, inst.popT + dt / 0.35)
        const s = 0.3 + 0.7 * (1 - Math.pow(1 - inst.popT, 3))
        inst.visual.scale.setScalar(s)
      }

      if (inst.anim) {
        const a = inst.anim
        a.t = Math.min(1, a.t + dt / a.dur)
        const e = 1 - Math.pow(1 - a.t, 2)
        inst.root.position.lerpVectors(a.from, a.to, e)
        inst.root.position.y += Math.sin(a.t * Math.PI) * a.arc
        if (a.t >= 1) {
          inst.anim = null
          a.onDone?.()
        }
      }

      if (inst.visual) {
        inst.visual.traverse(o => {
          if (o.userData.flicker) o.scale.y = 1 + Math.sin(this.time * 14 + o.id) * 0.08
        })
      }

      if (inst.kind === 'teleport-pad' && inst.state === 'dormant' && inst.root.position.distanceTo(player) < 2.5) {
        this.setState(inst, 'attuned')
      }
    }

    if (this.carried) {
      this.carried.root.position.set(player.x, player.y + 0.95, player.z)
    }

    for (const [id, t] of this.revealTimers) {
      const left = t - dt
      if (left > 0) { this.revealTimers.set(id, left); continue }
      this.revealTimers.delete(id)
      const inst = this.items.get(id)
      if (inst) this.setHidden(inst, true)
    }

    for (let i = this.flames.length - 1; i >= 0; i--) {
      const f = this.flames[i]
      f.t = Math.min(1, f.t + dt / 0.8)
      f.mesh.position.lerpVectors(f.from, f.to, f.t)
      f.mesh.position.y += Math.sin(f.t * Math.PI) * 1.5
      if (f.t >= 1) {
        this.scene.remove(f.mesh)
        this.flames.splice(i, 1)
        const target = f.target
        if (target.kind === 'brambles') {
          this.setState(target, 'burning')
          target.revertTimer = 1.4
          target.revertTo = 'ash'
        } else if (target.kind === 'fire') {
          this.setState(target, 'burning')
        }
      }
    }
  }

  private animate(inst: Interactable, toPos: THREE.Vector3, dur: number, arc: number, onDone?: () => void): void {
    inst.anim = { from: inst.root.position.clone(), to: toPos.clone(), t: 0, dur, arc, onDone }
  }

  // ── Authoring helpers ─────────────────────────────────────────────────────

  /**
   * Lays out one example of every kind in a grid in front of `origin`.
   * Used by the debug editor ("Spawn test course") to exercise every verb.
   */
  spawnTestCourse(origin: THREE.Vector3, facing: THREE.Vector3): Interactable[] {
    const fwd = new THREE.Vector3(facing.x, 0, facing.z).normalize()
    if (fwd.lengthSq() < 0.01) fwd.set(0, 0, 1)
    const right = new THREE.Vector3(fwd.z, 0, -fwd.x)
    const at = (r: number, f: number) => {
      const p = origin.clone().addScaledVector(right, r).addScaledVector(fwd, f)
      return { x: p.x, z: p.z }
    }
    const P = 'tc-'
    const specs: InteractableSpec[] = [
      { id: P + 'puddle', kind: 'puddle', ...at(-6, 4) },
      { id: P + 'fire', kind: 'fire', ...at(-3, 4) },
      { id: P + 'brambles', kind: 'brambles', ...at(-3, 9) },
      { id: P + 'sprout', kind: 'sprout', ...at(0, 4) },
      { id: P + 'wall', kind: 'cracked-wall', ...at(3, 5) },
      { id: P + 'boulder', kind: 'boulder', ...at(6.5, 5) },
      { id: P + 'stone', kind: 'heavy-stone', ...at(10, 5) },
      { id: P + 'block', kind: 'block', ...at(-6, 9) },
      { id: P + 'plate', kind: 'pressure-plate', ...at(-6, 12), data: { opens: P + 'gate' } },
      { id: P + 'gate', kind: 'gate', ...at(-6, 16) },
      { id: P + 'crate', kind: 'crate', ...at(0, 9) },
      { id: P + 'pillar', kind: 'pillar', ...at(3, 10) },
      { id: P + 'switch', kind: 'switch', ...at(6, 12), data: { opens: P + 'gate' } },
      { id: P + 'orb', kind: 'item-orb', ...at(0, 16), data: { item: 'ether', qty: 1 } },
      { id: P + 'leaves', kind: 'leaf-pile', ...at(-9, 6), data: { hides: P + 'dig' } },
      { id: P + 'dig', kind: 'dig-spot', ...at(-9, 6), hidden: true, data: { item: 'gold_coin', qty: 3 } },
      { id: P + 'weeds', kind: 'weeds', ...at(-9, 10) },
      { id: P + 'tree', kind: 'shaky-tree', ...at(9, 10), data: { item: 'potion' } },
      { id: P + 'secret', kind: 'item-orb', ...at(-12, 4), hidden: true, data: { item: 'phoenix_down', qty: 1 } },
      { id: P + 'anchor-a', kind: 'lash-anchor', ...at(12, 2), data: { link: P + 'anchor-b' } },
      { id: P + 'anchor-b', kind: 'lash-anchor', ...at(18, 2), data: { link: P + 'anchor-a' } },
      { id: P + 'sand', kind: 'sand-patch', ...at(-4, -6), data: { radius: 3.5 } },
      { id: P + 'sand-gate', kind: 'sand-gate', ...at(-4, -9) },
      { id: P + 'pad', kind: 'teleport-pad', ...at(4, -5) },
    ]
    const a = at(12, 14)
    const b = at(16, 14)
    const g = this.collision.getGroundHeight(a.x, a.z)
    specs.push({ id: P + 'mover', kind: 'mover', ...a, y: g + 0.6, data: { a: [a.x, g + 0.6, a.z], b: [b.x, g + 0.6, b.z], period: 5 } })
    return this.spawnMany(specs)
  }

  /**
   * Restore a snapshot made by exportSpecs() onto interactables that already
   * exist (save slots). Unknown ids are skipped; state, visibility, data and
   * ground position are applied.
   */
  importStates(specs: InteractableSpec[]): void {
    for (const spec of specs) {
      const inst = spec.id ? this.items.get(spec.id) : undefined
      if (!inst || inst.kind !== spec.kind) continue
      if (this.carried === inst) this.carried = null
      inst.hidden = !!spec.hidden
      inst.data = { ...inst.data, ...(spec.data ?? {}) }
      inst.anim = null
      inst.root.position.set(spec.x, inst.root.position.y, spec.z)
      const state = spec.state && INTERACTABLE_KINDS[inst.kind].states[spec.state] ? spec.state : inst.state
      inst.state = state
      inst.revertTimer = 0
      inst.revertTo = null
      this.applyState(inst, false)
    }
  }

  /** Serializable snapshot of current state (save systems / editor export). */
  exportSpecs(): InteractableSpec[] {
    return this.all().map(i => ({
      id: i.id, kind: i.kind, x: +i.root.position.x.toFixed(2), z: +i.root.position.z.toFixed(2),
      state: i.state, hidden: i.hidden || undefined, data: Object.keys(i.data).length ? i.data : undefined,
    }))
  }
}
