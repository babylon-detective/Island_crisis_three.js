# Debug Editor

## Toggling (no reload)

| Way | Notes |
|---|---|
| **F2** | Works anywhere, including inside the editor. |
| **Ctrl/Cmd + Shift + D**, or **Ctrl/Cmd + D** | |
| `toggleDebug()` / `toggleDebug(true)` | From the browser console. |
| `#debug` in the URL | Read on load and on `hashchange`. |

Toggling calls `enableDebug()` / `disableDebug()` directly and syncs the URL with
`history.replaceState`, so the game is never reloaded. The state is persisted in
`localStorage['island-crisis.debug']`. A URL without a hash restores the last
state.

## Layout

Tab buttons sit on four border strips. Each edge shows one open panel at a time.

| Edge | Panels |
|---|---|
| **Top — Gameplay** | Battle (camera, victory, enemy intel), Items & Spawns |
| **Left — World** | Environment (lighting, spotlight, water), Collision, Rendering (post-FX, materials) |
| **Right — Actors** | Player (movement, physics, swim/float, wall push, shader), Camera (camera, dialogue camera), NPCs, Abilities ✨ (resources & rules, catalog, field interactables; see `ABILITY_SYSTEM.md`) |
| **Bottom — Tools** | Diagnostics (live renderer stats, helpers, console tools), Session |

Each panel has:

* a **filter box**. It matches control names and folder titles; Esc clears it.
* **section chips**. "All", or solo a single category.
* buttons for **⊞ / ⊟** (expand or collapse all), **📋** (print every config in
  the panel to the console) and **✕**.

Every folder keeps its own **📋 Print config to console** button.
**Session → Print ALL configs** dumps everything at once.

The open panels and solo chips are saved in
`localStorage['island-crisis.debugEditor.layout.v1']`.
**Session → Reset editor layout** clears them.

## Extending

```ts
import { registerEditorPanel, registerEditorSection } from './systems/DebugGUIManager'

// New category under an existing panel
registerEditorSection('player', {
  id: 'stamina',
  build: (gui, systems) => {
    const f = gui.addFolder('💨 Stamina')
    f.add(myConfig, 'max', 0, 200, 1)
  },
})

// New panel on any edge
registerEditorPanel({
  id: 'quests', label: 'Quests', icon: '📜', dock: 'top',
  sections: [{ id: 'flags', build: (gui) => { /* … */ } }],
})
```

For a print button outside the built-in panels, use
`addEditorPrintButton(folder, label, getData)`. It is the same 📋 helper the
built-in folders use.

Registration works before or after the editor opens. Sections build lazily the
first time their panel opens.
