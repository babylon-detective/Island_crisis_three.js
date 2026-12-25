# Input Control Architecture

Reference for the multi-layered input system across gameplay, dialogue,
battle, camera, and mobile UI.

This document exists to keep track of control complexity as input grows across
keyboard, mouse, gamepad, and touch.

---

## 1. Design Goal

The project has four physical input layers:

- Keyboard
- Mouse
- Gamepad
- Mobile touch

Every layer maps onto the same small set of **semantic actions**. A button is
not tied to one feature. It means the same thing everywhere:

| Semantic action | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Move / navigate highlight | `W A S D`, arrows | Left stick, D-pad | Tap ground, swipe, on-screen arrows |
| **Universal confirm** (talk, use highlighted item) | `K` | `A` | `A` button, or tap the item itself |
| Fight | `L` | `B` | `B` button |
| **Quick Menu** toggle (Items + Abilities rings, field only) | `J` | `X` | ⚡ |
| **Deep Menu** toggle (cards, incl. LOADOUT) | `I` | `Y` | ≡ |
| **Back one layer** (battle only) | `L` | `B` | `↩ Back` slot |
| **System Menu** toggle (cards) | `I` | `Y` | ≡ |
| Pause | `Enter` | `Start` | `IC` start button |
| **Cycle field party leader** (next / previous; 2+ members, field only) | `O` / `U` | `RB` / `LB` | leader chip `● NAME ⇄` beside the moon icon |
| **Party skit** "where to next?" (field only; the same control skips it) | `T` | `Select` | `💬` chip left of the moon icon (`⏭` while playing) |
| **Jump** (only at jump spots, where the `JUMP` word shows) | `K` / left click | `A` | tap `JUMP` |

The keyboard cluster **J I K L always mirrors the gamepad face buttons X Y A B**.
`O` / `U` sit on either side of that cluster and mirror the bumpers `RB` / `LB`.
`M` and `R` are not bound. `Q` / `E` only turn the PARTY card's 3D model (or
the wide Deep Menu's centre stage) while the Deep Menu is open.

**Jump spots:** there is no auto-jump. `JumpSpotSystem` shows `JUMP` while the
player stands in a spot's take-off zone, grounded, facing its landing. Confirm
reaches it as the **last link of the confirm chain** (battle → dialogue →
pickup → jump), so talking, the Keeper and pickups win where they overlap.
Spots live in `src/config/jump-spots.json`; `jumpSpotHere(distance)` captures
one where you stand and `showJumpSpots()` draws them.

**Menu hold-to-repeat (gamepad):** while the Quick Menu or Deep Menu is open,
holding the d-pad or stick repeats the move (first repeat after 350 ms, then
every 120 ms, speeding up to 60 ms). Battle and dialogue keep one move per
press. In the Deep Menu, ▲ ▼ on a card without rows scrolls the card.
Keyboard arrows already repeat through the OS key repeat.

**Save slot picker** (Keeper "Record / Remember the journey", title CONTINUE):
it owns input while open. `W/S` / ▲▼ / tap move, `K` / `A` / tap confirm,
`L` / `Esc` / `B` back, and the last row `↩ Back` opts out. It listens in the
window capture phase and swallows every key; `main.ts` keeps gamepad and touch
gameplay input neutral and freezes the world while `isSlotPickerOpen()`.

Three rules apply to every menu:

1. **One confirm button.** Whatever is highlighted is used with `K` / `A`.
   Touch can press the icon directly.
2. **No cancel button outside battle.** Each list ends with an explicit
   opt-out slot, such as `↩ Close`, `↩ Back` or `↩ Stay`. A dialogue tree ends
   with a "Goodbye" choice. **Exceptions:**
   - **Battle:** `L` / `B` / right click steps back one menu layer (target → ring
     → action bar → the previous party member's command) and stops a looping AUTO.
   - **Field target mode:** `L` / `B` / right click / `Esc` leaves target mode.

   The `↩ Back` slots stay for touch.
3. **Toggle to close.** A menu closes with the same control that opened it:
   `X` or `J` / gamepad `X` / ⚡ for the Quick Menu, and `Z` or `I` / gamepad `Y` / ≡ for the Deep Menu (keyboard `X` / `Z` sit next to WASD). Neither
   opens in battle — items and abilities come from the `ITM` / `ABL` icons, and
   in battle `J`/`X` opens the Auto menu (`AUT`: Replay · Auto-Act · Set-Actions
   · Macros), while `I`/`Y` do nothing.
4. **No control legends.** Menus, prompts and HUD show no "K Confirm"-style
   helper text; continue prompts are a bare `▶` glyph (tappable on touch).

The core rule is still:

**physical input -> semantic action -> owning gameplay system**

---

## 2. Ownership Model

### Navigation gameplay

- Movement owner: `PlayerController`
- Camera owner: `CameraManager`
- Proximity talk owner: `DialogueManager` (universal confirm)
- Proximity fight owner: `BattleSystem` (fight)
- Ledge climb: `PlayerController.updateAutoClimb` triggers it automatically
  when you hold movement toward a climbable ledge for 0.15 s. It needs no
  button.

### Quick Menu (`InventoryDisplay`)

- Two stacked 3D rings. **Items** is the lower ring and **Abilities** is the
  upper ring. Each ring ends with a `↩ Close` (battle: `↩ Back`) slot.
- **Static highlight:** one focus frame sits fixed in front of the player.
  ◀ ▶ spins the active ring under it; ▲ ▼ slides the whole ring stack
  vertically so the next tier passes through the frame.
- Contents and order come from the **loadout** (`LoadoutConfig`, edited on the
  Deep Menu LOADOUT card): the *field* loadout for the Quick Menu, the
  *battle* loadout for the battle rings. Max 8 entries per ring.
- Field (J / X / ⚡): freezes the world; abilities play the cast animation and
  VFX after the ring closes.
- Dialogue (J / X / ⚡): Items + Abilities (field loadout). The ring is placed in
  the dialogue shot at half size, with the highlighted slot between the camera
  and the NPC, slightly below eye level.
- Camera clearance: any non-highlighted slot near the lens or on the camera's
  side of the ring centre fades out, so nothing eclipses the view.
- Battle: opened only by `ITM` (Items ring) or `ABL` (Abilities ring), one tier
  each; reports a `QuickMenuResult` back to `BattleSystem`. `L` / `B` returns
  to the action bar.

### System Menu (`MenuSystem`)

- Card carousel ("Deep Menu"): **VITALS**, **COMBAT**, **ABILITIES**, **LOADOUT** and **ACTIONS**.
- **LOADOUT** (`LoadoutMenuCard`): LOOP row (Field ⇄ Battle), LIST row
  (Items → Abilities → Equip), then entries. Confirm switches an entry on/off
  (★, max 8). `⇅ ORDER` turns on reorder mode (confirm grabs, ▲ ▼ moves,
  confirm drops); touch has ▲ ▼ buttons per row. EQUIP picks the weapon:
  melee weapons dash in, ranged weapons fire from place.
- ◀ ▶ switches cards, ▲ ▼ moves between rows inside a card, and confirm acts
  on the highlighted row.
- **Wide layout** (landscape, at least 1024 × 600, mouse / trackpad): every
  card is on screen at once in two side columns around a centre stage. The
  focused card (◀ ▶, or a click) grows and is outlined. The stage always shows
  the highlighted character: the member viewed on the PARTY card while it is
  focused, otherwise the leader (drag, `Q` / `E` or the right stick turn it).
  Phones and tablets keep the one-card carousel.
- **ABILITIES** shows a collapsible Loop › Category › ability tree. Confirm
  expands or collapses a node. The detail box shows the ability's battle *and*
  field expressions.
- **ACTIONS**: confirm grabs a battle-bar action, ▲ ▼ moves it, and confirm
  drops it. The last row is `RESET ORDER`.

### Pause menu (`PauseOverlay`) and Control Guide (`ControlGuide`)

- Options: **RESUME · CONTROL GUIDE · HUB**.
- **CONTROL GUIDE** opens a full-screen, scrollable manual of every control
  combination for the device in use: Keyboard & Mouse, Gamepad or Touch. The
  tab follows the live input device (main.ts → `PauseOverlay.setInputMode`, and
  any key / pad input / touch inside the guide); tabs can also be picked by hand.
- Exit: ✕ (header) or CLOSE (footer, thumb reach) · `Esc` / `Backspace` ·
  gamepad `B`. Returns to the Pause menu; the `B` that closed it is ignored
  until released so it doesn't also resume.
- Inside the guide: ↑ ↓ / W S / stick / D-pad ▲ ▼ scroll · ← → / A D / Q E /
  LB RB / D-pad ◀ ▶ switch device tab.
- The guide's content lives in `ControlGuide.ts` (`GUIDE`) — update it with this
  document whenever a binding changes.

### Dialogue modal state

- Choice list owner: `DialogueManager`. ▲ ▼ moves between choices, and ◀ ▶
  switches between NPCs in a cluster.
- Confirm / continue owner: `DialogueManager`
- Dialogue has no cancel key. You leave by choosing the "Goodbye" option.

### Battle modal state

- Party-vs-party turns (`docs/PARTY_AND_TURNS.md`). In the command phase each
  living party member, fastest first, gets the action bar (allies:
  ATK ABL GRD ITM AUT; the Player also has TLK and ESC):
  1. ◀ ▶ highlights an action, then confirm.
  2. If the action needs a target and there is more than one candidate,
     ◀ ▶ cycles through them (enemies, or party members for heals / items)
     and a trailing `↩ Back` slot, then confirm.
- `ITM` / `ABL` open the battle rings centred on that member (the Player's
  battle loadout, or the ally's own abilities).
- `L` / `B` steps back: target → ring → action bar → the previous member's
  command (popped from the queue). While AUTO loops, `L` / `B` / right click
  stops it.
- `J` / `X` / `AUT` opens the Auto menu: Replay · Auto-Act · Set-Actions ·
  Macros (nested). The chosen mode repeats every round until it is stopped
  (`docs/PARTY_AND_TURNS.md`). There is no separate AUTO badge.
- Changing target (◀ ▶) sweeps the camera onto the new enemy and moves the
  ground target marker.
- Escape is a normal battle-bar action (`ESC`).

### Destination chooser (`ChoicePicker`)

- Teleport uses it: ◀ ▶ then confirm. The last slot is `↩ Stay`.

### Gamepad routing

- Hardware polling owner: `InputSystem`
- Semantic modal routing owner: `main.ts` (`handleModalGamepadInput`)
- Movement / look fallback owner: `PlayerController`

---

## 3. Input Layers

### Keyboard

| Context | Keys |
|---|---|
| Navigation | `WASD` move (runs by default) · hold `Shift` walk · `K` / left click talk / confirm / jump (at a jump spot) · `L` / right click fight · `X` or `J` Quick Menu · `Z` or `I` Deep Menu · `O` / `U` next / previous leader · `T` party skit · `Enter` pause · `Esc` release mouse look |
| Field target mode | camera look snap-locks the target nearest the aim line · `Q/E` / wheel (gamepad `LB/RB`) snap to previous / next target · `A/D` (or `W/S`) target · `K` select (casts at once when only one target is allowed) · `K` on CAST casts · `L` / `Esc` / `J` back |
| Quick menu | `A/D` slot · `W/S` ring · `K` use · `J` close |
| System Menu | `A/D` card · `W/S` row · `K` select · `I` close · `Q/E` turn the PARTY model |
| Save slots | `W/S` slot · `K` record / load / confirm · `L` or `Esc` back |
| Dialogue | `W/S` choice · `A/D` cluster NPC · `K` confirm / continue · `1-9` pick choice · `J` items ring |
| Battle | `A/D` (or `W/S`) action → `K` (ITM/ABL open a ring) → `A/D` target → `K` · `L` back one layer |
| Item pickup | `K` continue |
| Destination chooser | `A/D` choose · `K` confirm |

Listener order:

- `main.ts` registers its `document` keydown listener first. It owns the `J`
  and `I` toggles and `F2` (debug).
- The quick menu and the destination chooser listen in the **window capture
  phase**. They call `stopImmediatePropagation()` only for the keys they own,
  so battle, dialogue and player listeners never see those keys, while `J`,
  `I`, `Enter` and `F2` still reach `main.ts`.

### Mouse

- **Indoors** (zones in `src/config/camera-rigs.json`) the camera is directed: look input from any device only nudges it, then it eases back. Movement follows the directed view. See `docs/CAMERA_RIGS.md`.
- **Move mouse / trackpad:** camera look, on from the start (the pointer is captured when the browser allows it; uncaptured, the cursor's movement turns the camera).
  - `Esc` releases the pointer and turns mouse look off.
  - Any left click on the game turns it back on (and still does its `K` job).
- **Left click = `K` everywhere:** talk, pick up, continue dialogue, battle confirm, ring use, menu select, target mode select or cast.
- **Right click = `L` everywhere** (trackpad: two-finger click or Ctrl+click): battle back, stop AUTO, leave target mode, and in the field, fight.
- **How it's wired:** `main.ts onCanvasMouseDown` presses a virtual `K` / `L` key, so mouse and keyboard reach the same consumers.
  - It listens on the game container, which is also the pointer-lock target: while the mouse is captured, the browser delivers every click there (never to the canvas). Uncaptured, only clicks on the canvas count, so overlay buttons and chips keep their own click handlers.
  - Field order: left click tries talk, then pick up, then `K`; right click tries fight, then `L`.
  - Trackpad: a one-finger click / tap is a left click; a two-finger click / tap or Ctrl+click is a right click.
  - Freeview (debug) keeps its click-to-pick tools.

### Gamepad

| Context | Buttons |
|---|---|
| Navigation | Left stick move · right stick look · `A` talk / confirm / jump (at a jump spot) · `B` fight · `X` quick menu · `Y` system Menu · `RB` / `LB` next / previous leader · `Select` party skit · `Start` pause (no crouch / camera buttons — climbing, pushing and swimming are automatic) |
| Quick menu | ◀ ▶ slot · ▲ ▼ ring · `A` use · `X` close |
| System Menu | ◀ ▶ card · ▲ ▼ row · `A` select · `Y` close · right stick turns the PARTY model |
| Save slots | ▲ ▼ slot · `A` record / load / confirm · `B` back |
| Dialogue | ▲ ▼ choice · ◀ ▶ cluster NPC · `A` confirm |
| Battle | ◀ ▶ action → `A` (ITM/ABL open a ring) → ◀ ▶ target → `A` · `B` back one layer |

**Left-stick movement** (`GAMEPAD_MOVE` in `src/systems/GamepadLook.ts`):
- **Deadzone:** a radial, rescaled deadzone, inner 0.18 and outer 0.9, so a real stick reaches full tilt even on diagonals.
- **Direction:** fully 360°, with no per-axis gates.
- **Speed:** from **half tilt** upward the player moves **exactly as fast as the D-pad**; below that the speed ramps from 45 % for careful positioning.
- **Tuning:** Debug editor › Camera › **🎮 Gamepad move**. The values are persisted in `island-crisis.gamepadMove_v1`.

**Right-stick camera feel** (`src/systems/GamepadLook.ts`):

1. **Deadzone:** `InputSystem` applies a **radial deadzone that rescales** the output: inner 0.15, outer 0.95 for the right stick, and 0.2 for the left stick. Output starts at 0 just past the deadzone, so there is no jump, and diagonals behave like straight directions.
2. **Response curve:** `CameraManager.updatePlayerCameraFromGamepad` applies `|stick|^2.2`, so small tilts aim finely and full tilt turns fast.
3. **Turn rates:** the curved stick sets a target angular velocity, up to **3.0 rad/s yaw (~170°/s)** and **1.8 rad/s pitch**. Before this change both axes turned at about 1030°/s.
4. **Boost:** holding near full tilt for 0.45 s ramps the speed up to ×1.6.
5. **Easing:** the real velocity eases toward the target with a 0.09 s time constant. It's frame-rate independent, starts and stops smoothly, and doesn't drift. Pitch stops cleanly at its limits.
6. **Called every frame:** `PlayerController` calls the update on every frame of the gamepad path, so the velocity can settle back to zero.

Tune it live in the debug editor (F2): **Camera › 🎮 Gamepad look** has speeds, curve, smoothing, boost, deadzones, invert Y and ↺ Defaults. The values are saved in localStorage (`island-crisis.gamepadLook_v1`). Mouse, trackpad and touch look are unaffected.

`GamepadPlayerInput` provides:

- Edge-triggered fields: `confirmPressed`, `fightPressed`, `quickMenuPressed`,
  `systemMenuPressed`, `leaderNextPressed` (RB), `leaderPrevPressed` (LB),
  `navigateX`, `navigateY`
- Held fields: `jump` (A), `action` (B)

### Mobile touch

- Navigation: tap ground to move · drag to look · `A` / `B` buttons · ⚡ quick
  menu · ≡ system Menu.
- Quick menu: a 5-button bar (◀ ▼ Use ▲ ▶) with 44 px targets. You can also
  swipe horizontally for slots and vertically for rings.
- System Menu: swipe to change cards. Tap a row to select it, and tap it again
  to activate it.
- Battle: tap an action chip, then tap an enemy chip or `↩ Back`.
- Party leader: tap the `● NAME ⇄` chip beside the moon icon (shown with 2+
  travelling members, field only).
- Party skit: tap the `💬` chip left of the moon icon; a dot marks an unheard
  skit. While it plays the chip shows `⏭` and skips it.
- Jump: tap the `JUMP` word shown at jump spots.
- PARTY card: tap a member chip to view them, drag the 3D model to turn it.
- Save slots: tap a slot, then `YES` / `NO`; `↩ Back` closes the list.
- All layouts are designed for a phone width first. Panels are
  `min(420px, 100vw - 24px)` wide and touch targets are at least 44 px.

---

## 4. Routing Flow

### Keyboard flow

- `PlayerController` polls held `K` / `L` and routes them in this order:
  battle → dialogue → pickup.
- While `setContextInputBlocker` returns true, confirm and fight are swallowed.
  It returns true when the quick menu, the system Menu or the chooser is open,
  or the game is paused.
- While a world-freezing menu is open, `PlayerController.update` doesn't run.
  `main.ts` calls `suppressHeldActions()` every frame instead, so a key still
  held when the menu closes does not fire in the world.

### Gamepad flow

1. `InputSystem` polls the hardware and produces `GamepadPlayerInput`.
2. `main.ts` → `handleModalGamepadInput`, in this priority order:
   chooser → item pickup → quick menu → system Menu → battle → dialogue.
3. If a modal consumed the input, `PlayerController` receives neutral input.
   `gamepadHoldLatch` keeps `A` / `B` masked until they are released, so the
   press that closed a menu cannot confirm, fight or jump in the world.
4. `X` / `Y` toggles run only if no modal consumed the input that frame, so a
   close can't immediately reopen.

### Touch flow

- `PlayerController`: tap-to-move, touch look, virtual `A` / `B`
- `InventoryDisplay`: ring bar and swipes
- `MenuSystem`: card swipes and row taps
- `DialogueManager` / `BattleSystem`: overlay taps
- `main.ts`: `IC` (pause), ≡ and ⚡ (`toggleSystemMenu` / `toggleQuickMenu`)

### Mouse flow

1. A left click while a modal is open (battle, dialogue, rings, menus, pickup,
   chooser, target mode) presses a virtual `K`.
2. In the open field it tries talk (`DialogueManager.handleActionButton`), then
   pick up, otherwise presses `K`. Every left click also re-enables mouse look
   (`CameraManager.requestMouseLook`) if Esc turned it off.
3. A right click (or Ctrl+click) presses a virtual `L`. The context menu is suppressed.

---

## 5. Current Files

- `src/main.ts`: global routing, the `toggleQuickMenu` / `toggleSystemMenu`
  helpers, `handleModalGamepadInput`, the gamepad hold latch and the mobile
  buttons
- `src/systems/InputSystem.ts`: hardware polling and `GamepadPlayerInput`
- `src/systems/PlayerController.ts`: movement, `K` / `L` contextual routing,
  the context blocker and auto-climb
- `src/systems/InventoryDisplay.ts`: tiered quick-menu rings
- `src/systems/MenuSystem.ts`: system Menu cards, with the `MenuCard`
  hooks `onNavigate` / `onConfirm`
- `src/systems/abilities/AbilityMenuCard.ts`: the ABILITIES card
- `src/systems/abilities/ChoicePicker.ts`: the destination chooser
- `src/systems/DialogueSystem.ts`: dialogue prompt, choices and confirm
- `src/systems/BattleSystem.ts`: action → target selection and quick-menu
  results
- `src/systems/CameraManager.ts`: camera states

---

## 6. Modal Safety Rules

- Only one owner consumes confirm at a time. The quick menu, system Menu and
  chooser block `PlayerController` confirm while they are open.
- A press that closes a modal must not leak into the world. This is enforced
  by `suppressHeldActions()` for the keyboard and `gamepadHoldLatch` for the
  gamepad.
- The toggle that opened a menu is the only way to close it. Lists always end
  with an opt-out slot.
- Battle state blocks gameplay movement while it is active.
- Gamepad modal input is consumed before it reaches `PlayerController`.
- Mouse click actions are blocked while a camera fade is active.

---

## 7. Known Complexity Pressure Points

These are the areas most likely to regress as the project grows:

- `PlayerController` still owns both movement and some contextual gameplay
  actions, which makes it easy to accidentally duplicate modal behavior
- `main.ts` currently acts as the cross-device router for gamepad and mouse
  modal behavior
- Touch input has both world interaction and overlay interaction paths
- Camera state and modal state can drift apart unless explicitly reconciled

---

## 8. Recommended Future Refactor

The current system works, but long-term the clean architecture is:

### Central semantic input bus

Create a single action enum such as:

```ts
type InputAction =
  | 'move'
  | 'look'
  | 'confirm'
  | 'cancel'
  | 'talk'
  | 'fight'
  | 'attack'
  | 'guard'
  | 'item'
  | 'cameraMode'
  | 'pause'
```

Then route all devices into that single bus.

### Modal stack

Instead of each system checking whether it is active, use a modal priority
stack:

- Top modal gets first chance to consume input
- If unconsumed, input falls through to gameplay

Example modal priority:

1. Pause
2. Battle
3. Dialogue
4. Gameplay

That would remove most of the current cross-checking between systems.

---

## 9. Regression Checklist

Whenever input changes, verify all of these:

- `K` / `A` talks, continues dialogue, picks up items, and confirms battle
  actions and targets.
- `L` / `B` starts a fight near an enemy.
- `J` / `X` / ⚡ opens and closes the Quick Menu in the field and in dialogue
  (items + abilities, ring visible in the dialogue shot). In battle `J` / `X`
  opens the Auto menu and `I` / `Y` do nothing.
- In battle, `L` / `B` steps back target → ring → action bar → previous member.
- `W` / `S` (▲ ▼) switches between the Items and Abilities rings.
- `I` / `Y` / ≡ opens and closes the system Menu. The ABILITIES card tree
  expands with confirm.
- In battle, a group of two or more enemies gives you the target step. `↩ Back`
  returns you to action select.
- Closing a menu with `K` / `A` doesn't trigger talk, jump or fight in the
  world.
- Holding toward a climbable ledge climbs it automatically.
- Running off a ledge never jumps by itself; `JUMP` shows only at jump spots,
  and `K` / `A` / tap there leaps to the landing point.
- Holding the d-pad in the Quick / Deep Menu keeps scrolling; in battle and
  dialogue it moves once.
- `T` / `Select` / `💬` plays a party skit in the field and skips it while it
  plays; it does nothing in battle, dialogue or menus.
- Touch drag camera does not stick or drift. Battle chips execute on tap.

---

## 10. Related Docs

- `INSTRUCTIONS.md` for overall controls and architecture
- `docs/ABILITY_SYSTEM.md` for ability controls and the menu
- `docs/SCALING_ARCHITECTURE.md` for system growth and performance constraints