/**
 * ControlGuide — the in-game manual opened from the Pause menu ("CONTROL GUIDE").
 *
 * Shows every control combination for the device the player is using right now:
 *   Keyboard & Mouse · Gamepad · Touch
 * The tab follows the live input device (any key / gamepad input / touch
 * switches it); tapping or selecting a tab picks one manually.
 *
 * Mobile-first: full-screen scrollable sheet, 44 px targets, safe-area padding,
 * a ✕ in the header and a large CLOSE button at the bottom (thumb reach).
 * Exit: ✕ / CLOSE · Esc / Backspace · gamepad B. Closing returns to the Pause menu.
 * Navigate: ↑ ↓ / W S / stick scroll · ← → / A D / Q E / LB RB / D-pad ◀ ▶ switch tab.
 */

export type GuideDevice = 'keyboard' | 'gamepad' | 'touch'

interface GuideRow {
  /** Key chips; '+' between chips means "together", '/' means "either". */
  keys: string[]
  action: string
}
interface GuideSection {
  title: string
  note?: string
  rows: GuideRow[]
}

const DEVICE_LABEL: Record<GuideDevice, string> = {
  keyboard: '⌨ Keyboard & Mouse',
  gamepad: '🎮 Gamepad',
  touch: '📱 Touch',
}

// ─── Manual content (keep in sync with docs/INPUT_CONTROL_ARCHITECTURE.md) ──

const GUIDE: Record<GuideDevice, GuideSection[]> = {
  keyboard: [
    {
      title: 'Exploring',
      note: 'Left click (one-finger click or tap on a trackpad) does everything K does; right click (two-finger click or tap, or Ctrl+click) does everything L does — in every menu and in battle.',
      rows: [
        { keys: ['W', 'A', 'S', 'D'], action: 'Move' },
        { keys: ['Shift'], action: 'Walk (hold while moving; you run by default)' },
        { keys: ['Mouse', '/', 'Trackpad'], action: 'Look around (Esc stops it, click the game to resume)' },
        { keys: ['K', '/', 'Left click'], action: 'Talk · pick up · confirm (trackpad: click or tap)' },
        { keys: ['L', '/', 'Right click'], action: 'Fight when an enemy is close (trackpad: two-finger click or tap, Ctrl+click)' },
        { keys: ['X', '/', 'J'], action: 'Open / close the ⚡ Quick Menu' },
        { keys: ['Z', '/', 'I'], action: 'Open / close the Deep Menu' },
        { keys: ['O', '/', 'U'], action: 'Next / previous party leader — you take their body and field kit (2+ in the party)' },
        { keys: ['T'], action: 'Party talk: where to next? (T again skips it)' },
        { keys: ['Enter'], action: 'Pause' },
      ],
    },
    {
      title: 'Automatic moves',
      note: 'There is no crouch or climb button — your character reacts to the ground and walls by itself. Jumping happens only at marked spots.',
      rows: [
        { keys: ['JUMP', '+', 'K'], action: 'Leap: where the JUMP word shows (ledges, gaps), confirm or click it to jump' },
        { keys: ['Run 3 s'], action: 'Sprint: keep running for about 3 seconds to break into a sprint' },
        { keys: ['W A S D → ledge'], action: 'Climb: keep moving toward a climbable ledge and you pull yourself up' },
        { keys: ['W A S D → wall'], action: 'Push: walk into a wall or heavy object to push against it; you slide along walls instead of climbing them' },
        { keys: ['Deep water'], action: 'Swim: walk into deep water to swim, walk out onto land to stand again' },
        { keys: ['Walk off'], action: 'Fall & land: step off a ledge and you fall and land on your own' },
        { keys: ['Near person'], action: 'A TALK prompt appears — K or left click to talk' },
        { keys: ['Near enemy'], action: 'A FIGHT prompt appears — L or right click to fight; hostile enemies may also start a battle themselves' },
        { keys: ['Near item'], action: 'A ! prompt appears — K or left click to pick it up' },
      ],
    },
    {
      title: '⚡ Quick Menu',
      note: 'Items and abilities from your field loadout. The highlight stays still; the rings move.',
      rows: [
        { keys: ['A', '/', 'D'], action: 'Spin the ring to the previous / next slot' },
        { keys: ['W', '/', 'S'], action: 'Slide to the Abilities / Items ring' },
        { keys: ['K', '/', 'Left click'], action: 'Use the highlighted item or ability (an aimed ability then opens target mode)' },
        { keys: ['X', '/', 'J'], action: 'Close (or choose ↩ Close)' },
      ],
    },
    {
      title: 'Deep Menu',
      rows: [
        { keys: ['A', '/', 'D'], action: 'Previous / next card' },
        { keys: ['W', '/', 'S'], action: 'Move between rows' },
        { keys: ['K', '/', 'Left click'], action: 'Select · expand · toggle' },
        { keys: ['Z', '/', 'I'], action: 'Close' },
        { keys: ['LOADOUT', '+', 'K'], action: 'On LOOP / LIST: switch Field ⇄ Battle, Items → Abilities → Equip' },
        { keys: ['K', 'on entry'], action: 'Show ★ / hide ☆ it in that menu (max 8) · equip a weapon' },
        { keys: ['⇅ ORDER', '+', 'K'], action: 'Reorder: K grabs, W / S moves, K drops' },
        { keys: ['MACRO', '+', 'K'], action: 'Edit a macro: K cycles each member’s action, ability / item and target' },
        { keys: ['PARTY', '+', 'K'], action: 'MEMBER cycles who you view · LEAD makes them leader · TRAVEL: follow / wait' },
        { keys: ['Q', '/', 'E'], action: 'PARTY card: turn the 3D model (or drag it)' },
      ],
    },
    {
      title: '✦ Aiming a field ability',
      note: 'Abilities that act on things (Fire on a dead tree, Frost on water…) let you choose targets first. Everything the ability can affect glows in its colour; the locked target glows brighter and shows its name.',
      rows: [
        { keys: ['Mouse look'], action: 'Turn the camera: the lock snaps to the target you look toward' },
        { keys: ['Q', '/', 'E', '/', 'Wheel'], action: 'Snap the lock to the previous / next target (the camera swings to it)' },
        { keys: ['A', '/', 'D'], action: 'Highlight a target, CAST or Back (or point at it with the mouse after Esc)' },
        { keys: ['K', '/', 'Left click'], action: 'Select it — with enough EP select several, then CAST' },
        { keys: ['L', '/', 'Esc', '/', 'Right click'], action: 'Back to the abilities ring (nothing spent)' },
      ],
    },
    {
      title: 'Talking',
      rows: [
        { keys: ['K', '/', 'Left click'], action: 'Continue · choose the highlighted reply' },
        { keys: ['W', '/', 'S'], action: 'Highlight a reply' },
        { keys: ['A', '/', 'D'], action: 'Talk to another person in the group' },
        { keys: ['X', '/', 'J'], action: 'Quick Menu (use items or abilities mid-conversation)' },
      ],
    },
    {
      title: 'Saving (the white Keeper)',
      rows: [
        { keys: ['K', 'Keeper'], action: 'Talk to the glowing white Keeper: Record · Remember · Rest' },
        { keys: ['W', '/', 'S'], action: 'Highlight a slot (1–5)' },
        { keys: ['K', '/', 'Left click'], action: 'Record / load it · confirm Overwrite? / Return?' },
        { keys: ['L', '/', 'Esc', '/', 'Right click'], action: 'Back · ↩ Back closes the list' },
        { keys: ['CONTINUE'], action: 'Title screen: pick a slot to resume (START is a new journey)' },
      ],
    },
    {
      title: 'Battle',
      note: 'Each party member picks a command (fastest first), then everything plays out by speed. The enemy side then answers. A missed attack costs that side its next 2 actions this round.',
      rows: [
        { keys: ['A', '/', 'D'], action: 'Highlight an action (W / S also work)' },
        { keys: ['K', '/', 'Left click'], action: 'Choose it · ITM opens Items · ABL opens that member’s Abilities' },
        { keys: ['A', '/', 'D'], action: 'Pick the target — an enemy, or a party member for heals / items' },
        { keys: ['L', '/', 'Right click'], action: 'Back one step: target → ring → actions → previous member' },
        { keys: ['X', '/', 'J'], action: 'Auto menu (AUT): Replay · Auto-Act · Set-Actions · Macros — repeats every round' },
        { keys: ['L', '/', 'Right click'], action: 'Stop AUTO (back to choosing commands)' },
        { keys: ['K', 'K', 'K'], action: 'Tap quickly to fast-forward the actions' },
        { keys: ['Enter'], action: 'Pause' },
      ],
    },
    {
      title: 'Pause',
      rows: [
        { keys: ['W', '/', 'S'], action: 'Highlight an option' },
        { keys: ['Enter'], action: 'Select' },
        { keys: ['Esc'], action: 'Resume' },
      ],
    },
    {
      title: 'Developer',
      rows: [
        { keys: ['F2'], action: 'Debug editor (also Ctrl / ⌘ + D)' },
        { keys: ['`'], action: 'Animation browser' },
        { keys: ['P'], action: 'Cycle a debug pose' },
        { keys: ['help()'], action: 'In the browser console: list debug commands' },
      ],
    },
  ],

  gamepad: [
    {
      title: 'Exploring',
      rows: [
        { keys: ['Left stick'], action: 'Move (D-pad also works)' },
        { keys: ['L3'], action: 'Walk (hold the left stick in; you run by default)' },
        { keys: ['Right stick'], action: 'Look around' },
        { keys: ['A'], action: 'Talk · pick up · confirm' },
        { keys: ['B'], action: 'Fight (when an enemy is close)' },
        { keys: ['X'], action: 'Open / close the ⚡ Quick Menu' },
        { keys: ['Y'], action: 'Open / close the Deep Menu' },
        { keys: ['RB', '/', 'LB'], action: 'Next / previous party leader — you take their body and field kit (2+ in the party)' },
        { keys: ['Select'], action: 'Party talk: where to next? (Select again skips it)' },
        { keys: ['Start'], action: 'Pause' },
      ],
    },
    {
      title: 'Automatic moves',
      note: 'There is no crouch or climb button — your character reacts to the ground and walls by itself. Jumping happens only at marked spots.',
      rows: [
        { keys: ['JUMP', '+', 'A'], action: 'Leap: where the JUMP word shows (ledges, gaps), press A to jump' },
        { keys: ['Run 3 s'], action: 'Sprint: keep running for about 3 seconds to break into a sprint' },
        { keys: ['Stick → ledge'], action: 'Climb: keep moving toward a climbable ledge and you pull yourself up' },
        { keys: ['Stick → wall'], action: 'Push: walk into a wall or heavy object to push against it; you slide along walls instead of climbing them' },
        { keys: ['Deep water'], action: 'Swim: walk into deep water to swim, walk out onto land to stand again' },
        { keys: ['Walk off'], action: 'Fall & land: step off a ledge and you fall and land on your own' },
        { keys: ['Near person'], action: 'A TALK prompt appears — A to talk' },
        { keys: ['Near enemy'], action: 'A FIGHT prompt appears — B to fight; hostile enemies may also start a battle themselves' },
        { keys: ['Near item'], action: 'A ! prompt appears — A to pick it up' },
      ],
    },
    {
      title: '✦ Aiming a field ability',
      note: 'Everything the ability can affect glows in its colour; the locked target glows brighter and shows its name.',
      rows: [
        { keys: ['Right stick'], action: 'Turn the camera: the lock snaps to the target you look toward' },
        { keys: ['LB', '/', 'RB'], action: 'Snap the lock to the previous / next target (the camera swings to it)' },
        { keys: ['◀', '/', '▶'], action: 'Highlight a target, CAST or Back' },
        { keys: ['A'], action: 'Select it — with enough EP select several, then CAST' },
        { keys: ['B', '/', 'X'], action: 'Back to the abilities ring (nothing spent)' },
      ],
    },
    {
      title: '⚡ Quick Menu',
      note: 'Items and abilities from your field loadout. The highlight stays still; the rings move.',
      rows: [
        { keys: ['◀', '/', '▶'], action: 'Spin the ring to the previous / next slot' },
        { keys: ['▲', '/', '▼'], action: 'Slide to the Abilities / Items ring' },
        { keys: ['A'], action: 'Use the highlighted item or ability' },
        { keys: ['X'], action: 'Close (or choose ↩ Close)' },
      ],
    },
    {
      title: 'Deep Menu',
      rows: [
        { keys: ['◀', '/', '▶'], action: 'Previous / next card' },
        { keys: ['▲', '/', '▼'], action: 'Move between rows' },
        { keys: ['A'], action: 'Select · expand · toggle' },
        { keys: ['Y'], action: 'Close' },
        { keys: ['LOADOUT', '+', 'A'], action: 'On LOOP / LIST: switch Field ⇄ Battle, Items → Abilities → Equip' },
        { keys: ['A', 'on entry'], action: 'Show ★ / hide ☆ it in that menu (max 8) · equip a weapon' },
        { keys: ['⇅ ORDER', '+', 'A'], action: 'Reorder: A grabs, ▲ ▼ moves, A drops' },
        { keys: ['MACRO', '+', 'A'], action: 'Edit a macro: A cycles each member’s action, ability / item and target' },
        { keys: ['PARTY', '+', 'A'], action: 'MEMBER cycles who you view · LEAD makes them leader · TRAVEL: follow / wait' },
        { keys: ['Right stick'], action: 'PARTY card: turn the 3D model' },
      ],
    },
    {
      title: 'Talking',
      rows: [
        { keys: ['A'], action: 'Continue · choose the highlighted reply' },
        { keys: ['▲', '/', '▼'], action: 'Highlight a reply' },
        { keys: ['◀', '/', '▶'], action: 'Talk to another person in the group' },
        { keys: ['X'], action: 'Quick Menu (use items or abilities mid-conversation)' },
      ],
    },
    {
      title: 'Saving (the white Keeper)',
      rows: [
        { keys: ['A', 'Keeper'], action: 'Talk to the glowing white Keeper: Record · Remember · Rest' },
        { keys: ['▲', '/', '▼'], action: 'Highlight a slot (1–5)' },
        { keys: ['A'], action: 'Record / load it · confirm Overwrite? / Return?' },
        { keys: ['B'], action: 'Back · ↩ Back closes the list' },
        { keys: ['CONTINUE'], action: 'Title screen: pick a slot to resume (START is a new journey)' },
      ],
    },
    {
      title: 'Battle',
      note: 'Each party member picks a command (fastest first), then everything plays out by speed. The enemy side then answers. A missed attack costs that side its next 2 actions this round.',
      rows: [
        { keys: ['◀', '/', '▶'], action: 'Highlight an action (▲ ▼ also work)' },
        { keys: ['A'], action: 'Choose it · ITM opens Items · ABL opens that member’s Abilities' },
        { keys: ['◀', '/', '▶'], action: 'Pick the target — an enemy, or a party member for heals / items' },
        { keys: ['B'], action: 'Back one step: target → ring → actions → previous member' },
        { keys: ['X'], action: 'Auto menu (AUT): Replay · Auto-Act · Set-Actions · Macros — repeats every round' },
        { keys: ['B'], action: 'Stop AUTO (back to choosing commands)' },
        { keys: ['A', 'A', 'A'], action: 'Tap quickly to fast-forward the actions' },
        { keys: ['Start'], action: 'Pause' },
      ],
    },
    {
      title: 'Pause',
      rows: [
        { keys: ['▲', '/', '▼'], action: 'Highlight an option' },
        { keys: ['A'], action: 'Select' },
        { keys: ['B', '/', 'Start'], action: 'Resume' },
      ],
    },
  ],

  touch: [
    {
      title: 'Exploring',
      rows: [
        { keys: ['Tap ground'], action: 'Walk there' },
        { keys: ['Double-tap', '+', 'hold'], action: 'Walk (you run by default)' },
        { keys: ['Drag'], action: 'Look around' },
        { keys: ['Tap a person'], action: 'Walk up to them' },
        { keys: ['TALK'], action: 'Tap the prompt to talk · pick up' },
        { keys: ['FIGHT'], action: 'Tap the prompt to fight' },
        { keys: ['⚡'], action: 'Open / close the Quick Menu (top right)' },
        { keys: ['≡'], action: 'Open / close the Deep Menu (top right)' },
        { keys: ['IC'], action: 'Pause (top left)' },
        { keys: ['● NAME ⇄'], action: 'Tap the leader chip (top centre) to switch party leader — body and field kit' },
        { keys: ['💬'], action: 'Party talk: where to next? (tap ⏭ to skip)' },
      ],
    },
    {
      title: 'Automatic moves',
      note: 'There is no crouch or climb button — your character reacts to the ground and walls by itself. Jumping happens only at marked spots.',
      rows: [
        { keys: ['JUMP'], action: 'Leap: where the JUMP word shows (ledges, gaps), tap it to jump' },
        { keys: ['Run 3 s'], action: 'Sprint: keep running for about 3 seconds to break into a sprint' },
        { keys: ['Walk → ledge'], action: 'Climb: keep moving toward a climbable ledge and you pull yourself up' },
        { keys: ['Walk → wall'], action: 'Push: walk into a wall or heavy object to push against it; you slide along walls instead of climbing them' },
        { keys: ['Deep water'], action: 'Swim: walk into deep water to swim, walk out onto land to stand again' },
        { keys: ['Walk off'], action: 'Fall & land: step off a ledge and you fall and land on your own' },
        { keys: ['Near person'], action: 'A TALK prompt appears — tap TALK to talk' },
        { keys: ['Near enemy'], action: 'A FIGHT prompt appears — tap FIGHT to fight; hostile enemies may also start a battle themselves' },
        { keys: ['Near item'], action: 'A ! prompt appears — tap it to pick the item up' },
      ],
    },
    {
      title: '⚡ Quick Menu',
      note: 'Items and abilities from your field loadout. The highlight stays still; the rings move.',
      rows: [
        { keys: ['◀', '/', '▶'], action: 'Spin the ring (or swipe left / right low on the screen)' },
        { keys: ['▲', '/', '▼'], action: 'Slide between rings (or swipe up / down)' },
        { keys: ['Use'], action: 'Use the highlighted item or ability' },
        { keys: ['⚡'], action: 'Close (or choose ↩ Close)' },
      ],
    },
    {
      title: 'Deep Menu',
      rows: [
        { keys: ['Swipe'], action: 'Previous / next card' },
        { keys: ['Tap a row'], action: 'Select · expand · toggle' },
        { keys: ['≡'], action: 'Close' },
        { keys: ['LOADOUT', 'LOOP / LIST'], action: 'Tap to switch Field ⇄ Battle, Items → Abilities → Equip' },
        { keys: ['Tap entry'], action: 'Show ★ / hide ☆ it in that menu (max 8) · equip a weapon' },
        { keys: ['▲', '/', '▼'], action: 'Move an entry up / down in the order' },
        { keys: ['MACRO', 'Tap a row'], action: 'Cycle each member’s action, ability / item and target' },
        { keys: ['PARTY', 'Tap'], action: 'Tap a member chip to view them · LEAD · TRAVEL follow / wait' },
        { keys: ['Drag model'], action: 'PARTY card: turn the 3D model' },
      ],
    },
    {
      title: 'Talking',
      rows: [
        { keys: ['Tap reply'], action: 'Choose it' },
        { keys: ['▶'], action: 'Tap to continue' },
        { keys: ['◀ name ▶'], action: 'Tap the arrows to talk to another person in the group' },
        { keys: ['⚡'], action: 'Quick Menu (use items or abilities mid-conversation)' },
      ],
    },
    {
      title: 'Saving (the white Keeper)',
      rows: [
        { keys: ['TALK', 'Keeper'], action: 'Talk to the glowing white Keeper: Record · Remember · Rest' },
        { keys: ['Tap slot'], action: 'Record / load it · tap YES / NO to confirm' },
        { keys: ['↩ Back'], action: 'Close the list' },
        { keys: ['CONTINUE'], action: 'Title screen: pick a slot to resume (START is a new journey)' },
      ],
    },
    {
      title: 'Battle',
      rows: [
        { keys: ['Tap action'], action: 'ATK · ABL · GRD · TLK · ITM · AUT · ESC (allies: ATK ABL GRD ITM AUT)' },
        { keys: ['ITM', '/', 'ABL'], action: 'Open the Items / Abilities ring — tap Use' },
        { keys: ['Tap target'], action: 'An enemy, or a party member for heals / items' },
        { keys: ['↩ Back'], action: 'Back one step (to the previous member’s command)' },
        { keys: ['AUT'], action: 'Auto menu: Replay · Auto-Act · Set-Actions · Macros — repeats every round' },
        { keys: ['B'], action: 'Stop AUTO (back to choosing commands)' },
        { keys: ['Tap', 'Tap', 'Tap'], action: 'Tap quickly to fast-forward the actions' },
        { keys: ['IC'], action: 'Pause' },
      ],
    },
    {
      title: 'Pause',
      rows: [
        { keys: ['Tap option'], action: 'Select it' },
        { keys: ['RESUME'], action: 'Back to the game' },
      ],
    },
  ],
}

const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const DEVICES: GuideDevice[] = ['keyboard', 'gamepad', 'touch']

export class ControlGuide {
  private root: HTMLDivElement | null = null
  private body: HTMLDivElement | null = null
  private tabsEl: HTMLDivElement | null = null
  private device: GuideDevice = 'keyboard'
  private onClose: (() => void) | null = null
  private padPrev: boolean[] = []
  private padArmed = false
  private boundTouch = (e: TouchEvent) => {
    // A touch anywhere except the tab bar means "I'm on touch".
    if ((e.target as HTMLElement | null)?.closest('[data-guide-tab]')) return
    this.autoSwitch('touch')
  }

  isOpen(): boolean { return this.root !== null }

  /** Live input device (from main.ts); the open guide follows it. */
  setDevice(device: GuideDevice): void {
    if (this.device === device) return
    this.device = device
    if (this.root) this.render()
  }

  open(device: GuideDevice, onClose: () => void): void {
    if (this.root) return
    this.device = device
    this.onClose = onClose
    this.padArmed = false
    this.padPrev = []

    const root = document.createElement('div')
    root.id = 'control-guide'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', 'Control Guide')
    root.style.cssText =
      'position:fixed;inset:0;z-index:13100;display:flex;flex-direction:column;' +
      'background:rgba(6,10,20,0.97);color:#e8eef8;font-family:"Courier New",monospace;' +
      'padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);' +
      'box-sizing:border-box;user-select:none;-webkit-user-select:none;'

    // Header: title + ✕
    const header = document.createElement('div')
    header.style.cssText =
      'flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:12px 12px 8px 16px;' +
      'border-bottom:1px solid rgba(255,255,255,0.08);'
    const title = document.createElement('div')
    title.textContent = 'CONTROL GUIDE'
    title.style.cssText =
      'flex:1;min-width:0;font-family:"Storm Gust","Arial",sans-serif;font-size:clamp(20px,6vw,30px);' +
      'letter-spacing:4px;color:#cfe4ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;'
    const close = this.makeButton('✕', () => this.close())
    close.setAttribute('aria-label', 'Close control guide')
    close.style.cssText += 'width:48px;height:48px;font-size:22px;flex:0 0 auto;'
    header.append(title, close)

    // Device tabs
    const tabs = document.createElement('div')
    tabs.style.cssText =
      'flex:0 0 auto;display:grid;grid-template-columns:repeat(3,1fr);gap:6px;padding:10px 12px;'
    this.tabsEl = tabs

    // Scrollable body
    const body = document.createElement('div')
    body.style.cssText =
      'flex:1 1 auto;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;' +
      'padding:4px 12px 16px;touch-action:pan-y;'
    this.body = body

    // Footer: big CLOSE (thumb reach on phones)
    const footer = document.createElement('div')
    footer.style.cssText =
      'flex:0 0 auto;padding:10px 12px calc(10px + env(safe-area-inset-bottom));' +
      'border-top:1px solid rgba(255,255,255,0.08);display:flex;justify-content:center;'
    const closeBig = this.makeButton('CLOSE', () => this.close())
    closeBig.style.cssText += 'width:min(420px,100%);height:52px;font-size:16px;letter-spacing:4px;'
    footer.appendChild(closeBig)

    root.append(header, tabs, body, footer)
    document.body.appendChild(root)
    this.root = root

    document.addEventListener('keydown', this.handleKey, true)
    document.addEventListener('touchstart', this.boundTouch, { passive: true, capture: true })
    this.render()
  }

  close(): void {
    if (!this.root) return
    document.removeEventListener('keydown', this.handleKey, true)
    document.removeEventListener('touchstart', this.boundTouch, { capture: true } as EventListenerOptions)
    this.root.remove()
    this.root = this.body = this.tabsEl = null
    const cb = this.onClose
    this.onClose = null
    cb?.()
  }

  /**
   * Gamepad polling (called by PauseOverlay while the guide is open).
   * Edge-triggered; buttons already held when the guide opened are ignored
   * until released, so the press that opened it can't close it.
   */
  pollGamepad(gp: Gamepad): void {
    const pressed = gp.buttons.map(b => b.pressed)
    if (!this.padArmed) {
      if (!pressed.some(Boolean)) this.padArmed = true
      this.padPrev = pressed
      return
    }
    const edge = (i: number) => pressed[i] && !this.padPrev[i]
    const anyInput = pressed.some(Boolean) || gp.axes.some(a => Math.abs(a) > 0.5)
    if (anyInput) this.autoSwitch('gamepad')

    if (edge(1)) { this.padPrev = pressed; this.close(); return }      // B — close
    if (edge(14) || edge(4)) this.cycleDevice(-1)                     // ◀ / LB
    if (edge(15) || edge(5)) this.cycleDevice(1)                      // ▶ / RB
    // Smooth scroll with the stick or held D-pad
    const y = Math.abs(gp.axes[1]) > 0.25 ? gp.axes[1] : Math.abs(gp.axes[3] ?? 0) > 0.25 ? gp.axes[3] : 0
    const dpad = pressed[12] ? -1 : pressed[13] ? 1 : 0
    const dy = (y || dpad) * 14
    if (dy && this.body) this.body.scrollTop += dy
    this.padPrev = pressed
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private handleKey = (e: KeyboardEvent): void => {
    if (!this.root) return
    // The guide owns the keyboard while open (capture phase, before PauseOverlay).
    e.stopPropagation()
    this.autoSwitch('keyboard')
    switch (e.code) {
      case 'Escape': case 'Backspace':
        e.preventDefault(); this.close(); break
      case 'ArrowUp': case 'KeyW':
        e.preventDefault(); this.scrollBy(-120); break
      case 'ArrowDown': case 'KeyS':
        e.preventDefault(); this.scrollBy(120); break
      case 'PageUp':
        e.preventDefault(); this.scrollBy(-(this.body?.clientHeight ?? 400) * 0.9); break
      case 'PageDown': case 'Space':
        e.preventDefault(); this.scrollBy((this.body?.clientHeight ?? 400) * 0.9); break
      case 'ArrowLeft': case 'KeyA': case 'KeyQ':
        e.preventDefault(); this.cycleDevice(-1); break
      case 'ArrowRight': case 'KeyD': case 'KeyE':
        e.preventDefault(); this.cycleDevice(1); break
      case 'Enter': case 'NumpadEnter':
        e.preventDefault(); break // keep Enter from toggling pause underneath
    }
  }

  private autoSwitch(device: GuideDevice): void {
    if (this.device !== device) this.setDevice(device)
  }

  private cycleDevice(dir: number): void {
    const i = DEVICES.indexOf(this.device)
    this.setDevice(DEVICES[(i + dir + DEVICES.length) % DEVICES.length])
  }

  private scrollBy(dy: number): void {
    this.body?.scrollBy({ top: dy, behavior: 'smooth' })
  }

  private render(): void {
    if (!this.tabsEl || !this.body) return
    this.tabsEl.innerHTML = ''
    for (const d of DEVICES) {
      const on = d === this.device
      const tab = this.makeButton(DEVICE_LABEL[d], () => this.setDevice(d))
      tab.dataset.guideTab = d
      tab.setAttribute('aria-pressed', String(on))
      tab.style.cssText +=
        `min-height:44px;font-size:clamp(11px,3.2vw,14px);padding:6px 4px;` +
        (on ? 'background:#ffd866;color:#141414;border-color:#ffd866;font-weight:bold;' : '')
      this.tabsEl.appendChild(tab)
    }

    const sections = GUIDE[this.device]
    this.body.innerHTML =
      '<div style="max-width:680px;margin:0 auto;">' +
      sections.map(sec =>
        '<section style="margin:10px 0 14px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.08);' +
          'border-radius:10px;padding:10px 12px;">' +
          `<h3 style="margin:0 0 4px;font-size:14px;letter-spacing:3px;color:#9fd8ff;font-weight:bold;">${esc(sec.title.toUpperCase())}</h3>` +
          (sec.note ? `<div style="font-size:12px;color:#8a97ab;margin-bottom:6px;line-height:1.4;">${esc(sec.note)}</div>` : '') +
          sec.rows.map(r =>
            '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:7px 0;' +
              'border-top:1px solid rgba(255,255,255,0.05);">' +
              `<div style="flex:0 0 auto;min-width:min(150px,40vw);display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${this.renderKeys(r.keys)}</div>` +
              `<div style="flex:1 1 180px;font-size:13px;line-height:1.4;color:#dfe7f2;">${esc(r.action)}</div>` +
            '</div>',
          ).join('') +
        '</section>',
      ).join('') +
      '</div>'
    this.body.scrollTop = 0
  }

  private renderKeys(keys: string[]): string {
    return keys.map(k => {
      if (k === '+' || k === '/') {
        return `<span style="color:#7d8aa0;font-size:12px;">${k === '+' ? '+' : 'or'}</span>`
      }
      return '<kbd style="display:inline-block;min-width:22px;text-align:center;padding:3px 8px;border-radius:6px;' +
        'background:rgba(255,216,102,0.10);border:1px solid rgba(255,216,102,0.45);border-bottom-width:2px;' +
        `color:#ffd866;font:bold 12px "Courier New",monospace;white-space:nowrap;">${esc(k)}</kbd>`
    }).join('')
  }

  private makeButton(label: string, onPress: () => void): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.textContent = label
    btn.style.cssText =
      'background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.2);border-radius:8px;' +
      'color:#e8eef8;font-family:"Courier New",monospace;cursor:pointer;touch-action:manipulation;' +
      '-webkit-tap-highlight-color:transparent;'
    // Pointer events cover mouse + touch; stop them reaching the pause overlay / game.
    btn.addEventListener('pointerup', ev => { ev.preventDefault(); ev.stopPropagation(); onPress() })
    btn.addEventListener('touchend', ev => { ev.preventDefault(); ev.stopPropagation() }, { passive: false })
    return btn
  }
}
