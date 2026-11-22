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
| **Quick menu** toggle (Items + Abilities rings) | `J` | `X` | 🎒 |
| **System Menu** toggle (cards) | `I` | `Y` | ≡ |
| Pause | `Enter` | `Start` | `IC` start button |
| Camera mode | — | `R3` | — |

The keyboard cluster **J I K L always mirrors the gamepad face buttons X Y A B**.
`M`, `Q`, `R` and gamepad `Select` / `RB` are no longer bound.

Three rules apply to every menu:

1. **One confirm button.** Whatever is highlighted is used with `K` / `A`.
   Touch can press the icon directly.
2. **No cancel button.** Each list ends with an explicit opt-out slot, such as
   `↩ Close`, `↩ Back` or `↩ Stay`. A dialogue tree ends with a "Goodbye"
   choice.
3. **Toggle to close.** A menu closes with the same control that opened it:
   `J`/`X` for the quick menu, and `I`/`Y`/≡ for the system Menu.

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

### Quick menu (`InventoryDisplay`)

- Two stacked 3D rings. **Items** is the lower ring and **Abilities** is the
  upper ring. Each ring ends with a `↩ Close` slot.
- The abilities shown depend on the loop: field verbs while exploring, battle
  verbs in battle. In dialogue, the ring shows Items only.
- ◀ ▶ moves between slots, ▲ ▼ switches rings, and confirm uses the slot.
- It freezes the world in the field. In battle, it reports a
  `QuickMenuResult` back to `BattleSystem`.

### System Menu (`MenuSystem`)

- Card carousel: **VITALS**, **COMBAT**, **ABILITIES** and **ACTIONS**.
- ◀ ▶ switches cards, ▲ ▼ moves between rows inside a card, and confirm acts
  on the highlighted row.
- **ABILITIES** shows a collapsible Loop › Category › ability tree. Confirm
  expands or collapses a node. The detail box shows the ability's battle *and*
  field expressions.
- **ACTIONS**: confirm grabs a battle-bar action, ▲ ▼ moves it, and confirm
  drops it. The last row is `RESET ORDER`.

### Dialogue modal state

- Choice list owner: `DialogueManager`. ▲ ▼ moves between choices, and ◀ ▶
  switches between NPCs in a cluster.
- Confirm / continue owner: `DialogueManager`
- Dialogue has no cancel key. You leave by choosing the "Goodbye" option.

### Battle modal state

- Two-step selection in `BattleSystem`:
  1. ◀ ▶ highlights an action, then confirm.
  2. If the action needs a target and the group has more than one enemy,
     ◀ ▶ cycles through the enemies and a trailing `↩ Back` slot, then
     confirm.
- `ITM` / `ABL` (or `J` / `X`) open the quick-menu rings. Choosing an ability
  that targets an enemy leads into step 2.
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
| Navigation | `WASD` move · `Shift` run · `K` talk / confirm · `L` fight · `J` quick menu · `I` system Menu · `Enter` pause |
| Quick menu | `A/D` slot · `W/S` ring · `K` use · `J` close |
| System Menu | `A/D` card · `W/S` row · `K` select · `I` close |
| Dialogue | `W/S` choice · `A/D` cluster NPC · `K` confirm / continue · `1-9` pick choice · `J` items ring |
| Battle | `A/D` (or `W/S`) action → `K` → `A/D` target / `↩ Back` → `K` · `J` quick menu |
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

Navigation gameplay:

- Move mouse: camera look
- Left click: `TALK`
- Right click: `FIGHT`

Mouse clicks only trigger `TALK` / `FIGHT` during gameplay navigation.

### Gamepad

| Context | Buttons |
|---|---|
| Navigation | Left stick move · right stick look · `A` talk / confirm · `B` fight · `X` quick menu · `Y` system Menu · `R3` camera · `Start` pause |
| Quick menu | ◀ ▶ slot · ▲ ▼ ring · `A` use · `X` close |
| System Menu | ◀ ▶ card · ▲ ▼ row · `A` select · `Y` close |
| Dialogue | ▲ ▼ choice · ◀ ▶ cluster NPC · `A` confirm |
| Battle | ◀ ▶ action → `A` → ◀ ▶ target → `A` · `X` quick menu |

`GamepadPlayerInput` provides:

- Edge-triggered fields: `confirmPressed`, `fightPressed`, `quickMenuPressed`,
  `systemMenuPressed`, `navigateX`, `navigateY`
- Held fields: `jump` (A), `action` (B)

### Mobile touch

- Navigation: tap ground to move · drag to look · `A` / `B` buttons · 🎒 quick
  menu · ≡ system Menu.
- Quick menu: a 5-button bar (◀ ▼ Use ▲ ▶) with 44 px targets. You can also
  swipe horizontally for slots and vertically for rings.
- System Menu: swipe to change cards. Tap a row to select it, and tap it again
  to activate it.
- Battle: tap an action chip, then tap an enemy chip or `↩ Back`.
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
- `main.ts`: `IC` (pause), ≡ and 🎒 (`toggleSystemMenu` / `toggleQuickMenu`)

### Mouse flow

1. Left click tries `DialogueManager.handleActionButton()`.
2. Right click tries `BattleSystem.handleAttackButton()`.
3. These only apply while navigation gameplay is active.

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
- `J` / `X` opens and closes the quick menu in the field, in dialogue (items
  only) and in battle.
- `W` / `S` (▲ ▼) switches between the Items and Abilities rings.
- `I` / `Y` / ≡ opens and closes the system Menu. The ABILITIES card tree
  expands with confirm.
- In battle, a group of two or more enemies gives you the target step. `↩ Back`
  returns you to action select.
- Closing a menu with `K` / `A` doesn't trigger talk, jump or fight in the
  world.
- Holding toward a climbable ledge climbs it automatically.
- Touch drag camera does not stick or drift. Battle chips execute on tap.

---

## 10. Related Docs

- `INSTRUCTIONS.md` for overall controls and architecture
- `docs/ABILITY_SYSTEM.md` for ability controls and the menu
- `docs/SCALING_ARCHITECTURE.md` for system growth and performance constraints