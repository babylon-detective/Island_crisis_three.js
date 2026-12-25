/** Debug editor section (Camera › Indoor rigs) and console helpers for the camera rigs. */
import * as THREE from 'three'
import type { GUI } from 'three/examples/jsm/libs/lil-gui.module.min.js'
import { registerEditorSection, addEditorPrintButton } from '../DebugGUIManager'
import type { CameraManager } from '../CameraManager'
import { CAMERA_RIG_SETTINGS } from './CameraRigSystem'
import type { PlayerSpace } from './CameraRigTypes'

const describe = (s: PlayerSpace): string =>
  s.kind === 'outdoor' ? 'OUTDOORS' : `INDOORS: ${s.spaceLabel}, ${s.zoneLabel}`

export function installCameraRigDebug(camera: CameraManager, scene: THREE.Scene, getFeet: () => THREE.Vector3): void {
  const rigs = camera.rigs
  const state = { space: describe(rigs.getSpace()), showZones: false }
  rigs.onSpaceChange(s => {
    state.space = describe(s)
    console.log(`📷 ${state.space}`)
  })
  const zones = (on: boolean) => { state.showZones = on; rigs.showZones(scene, on) }
  const zoneHere = (size = 8) => {
    const zone = rigs.captureZone(getFeet(), camera.getThirdPersonYaw(), size)
    console.log('📋 Add to a space in src/config/camera-rigs.json:\n' + JSON.stringify(zone, null, 2))
    return zone
  }

  const w = window as any
  w.cameraSpace = () => { console.log(`📷 ${describe(rigs.getSpace())}`); return rigs.getSpace() }
  w.cameraRigs = (on = true) => { CAMERA_RIG_SETTINGS.enabled = on; return on }
  w.cameraZones = (on = true) => { zones(on); return on }
  w.cameraZoneHere = zoneHere

  registerEditorSection('camera', {
    id: 'camera-rigs',
    build: (gui: GUI) => {
      const s = CAMERA_RIG_SETTINGS
      const f = gui.addFolder('🏛 Indoor rigs')
      f.add(state, 'space').name('Player is').listen().disable()
      f.add(s, 'enabled').name('Rigs on')
      f.add(state, 'showZones').name('Show zones').listen().onChange(zones)
      f.add(s, 'blendSeconds', 0.05, 3, 0.05).name('Blend (s)')
      f.add(s, 'nudgeYaw', 0, 60, 1).name('Look nudge ↔ (°)')
      f.add(s, 'nudgePitch', 0, 40, 1).name('Look nudge ↕ (°)')
      f.add(s, 'nudgeReturn', 0.5, 10, 0.1).name('Nudge return speed')
      for (const zone of rigs.getZoneDefs()) {
        const z = f.addFolder(zone.label)
        z.close()
        const r = zone.rig
        if (r.type === 'track') z.add(r, 'distance', 2, 12, 0.1).name('Distance')
        else z.add(r, 'radius', 5, 12, 0.1).name('Distance from axis')
        z.add(r, 'height', 0.5, 8, 0.1).name('Height')
        z.add(r, 'lookHeight', 0, 3, 0.05).name('Look height')
        z.add(r, 'fov', 30, 90, 1).name('FOV')
      }
      f.add({ here: () => zoneHere() }, 'here').name('📋 Print a zone here')
      addEditorPrintButton(f, 'Camera zones', () => rigs.getZoneDefs())
    },
  })
}
