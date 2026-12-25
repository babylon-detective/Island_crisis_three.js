/** Data format of src/config/camera-rigs.json. See docs/CAMERA_RIGS.md. */
import type * as THREE from 'three'

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]

/** Heights are the player's feet. */
export type ZoneShape =
  | { type: 'box'; min: Vec3; max: Vec3 }
  | { type: 'cylinder'; center: Vec2; radius: number; y: Vec2 }

interface Framing {
  /** Camera height above the player's feet. */
  height: number
  /** Height above the feet the camera looks at. */
  lookHeight: number
  fov: number
}

/** Directed view: keeps one heading while following the player. */
export interface TrackRigDef extends Framing {
  type: 'track'
  distance: number
  /** View direction on the map (degrees). Use this or `around`. */
  heading?: number
  /**
   * Room wrapped around a central pillar: each of its four sides gets its own
   * heading, leading the shorter way round to the side at `goalAngle`.
   */
  around?: { center: Vec2; goalAngle: number }
  /** Point the framing leans toward (a staircase, a door). */
  goal?: Vec3
}

/** Side view circling a vertical axis (spiral stairs). */
export interface SpiralRigDef extends Framing {
  type: 'spiral'
  center: Vec2
  /** Camera distance from the axis; must be outside the stairs. */
  radius: number
  /** [bottom, top] of each floor slab the camera has to pass. */
  slabs?: Vec2[]
  /** Half-width of the opening in those slabs. */
  well?: number
}

export type RigDef = TrackRigDef | SpiralRigDef

export interface CameraZoneDef {
  id: string
  label: string
  shape: ZoneShape
  rig: RigDef
  priority?: number
}

export interface CameraSpaceDef {
  id: string
  label: string
  kind: 'building' | 'dungeon'
  zones: CameraZoneDef[]
}

/** Where the player is, as far as the camera (and anyone who asks) is concerned. */
export type PlayerSpace =
  | { kind: 'outdoor' }
  | { kind: 'indoor'; spaceId: string; spaceLabel: string; spaceKind: 'building' | 'dungeon'; zoneId: string; zoneLabel: string }

export interface CameraPose {
  pos: THREE.Vector3
  look: THREE.Vector3
  fov: number
}
