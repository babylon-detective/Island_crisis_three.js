/**
 * PauseOverlay - DOM-based pause menu overlay with keyboard and gamepad support.
 * Options: RESUME · CONTROL GUIDE (device-aware manual, see ControlGuide) · HUB.
 */
import { ControlGuide, type GuideDevice } from './ControlGuide'

export interface PauseOption {
  label: string;
  action: () => void;
}

export type HideCallback = () => void;

export class PauseOverlay {
  private container: HTMLDivElement | null = null;
  private options: PauseOption[] = [];
  private selectedIndex: number = 0;
  private pollInterval: number | null = null;
  private lastNavTime: number = 0;
  private readonly NAV_COOLDOWN = 150; // ms between navigation inputs
  private onHideCallback: HideCallback | null = null;
  private startButtonReleased: boolean = false; // Guard: Start must be released before overlay acts on it
  private guide = new ControlGuide();
  private device: GuideDevice = 'keyboard';
  /** After the guide closes, ignore A / B / Start until released (the B that closed it must not resume). */
  private waitPadRelease = false;

  constructor() {
    this.options = [
      {
        label: 'RESUME',
        action: () => this.hide()
      },
      {
        label: 'CONTROL GUIDE',
        action: () => this.openGuide()
      },
      {
        label: 'HUB',
        action: () => {
          window.location.href = 'https://www.dreamdealer.dev';
        }
      }
    ];
  }

  /** Live input device from main.ts — the Control Guide shows that device's controls. */
  setInputMode(mode: 'keyboard' | 'mouse' | 'gamepad' | 'touch'): void {
    this.device = mode === 'mouse' ? 'keyboard' : mode;
    this.guide.setDevice(this.device);
  }

  private openGuide(): void {
    if (this.guide.isOpen()) return;
    if (this.container) this.container.style.visibility = 'hidden';
    this.guide.open(this.device, () => {
      this.waitPadRelease = true;
      this.lastNavTime = performance.now();
      if (this.container) this.container.style.visibility = 'visible';
    });
  }

  /**
   * Set callback to be called when overlay is hidden
   */
  onHide(callback: HideCallback): void {
    this.onHideCallback = callback;
  }

  show(): void {
    if (this.container) return; // Already showing

    this.selectedIndex = 0;
    this.startButtonReleased = false; // Start is still held, wait for release
    this.createOverlay();
    this.startInputPolling();
    
    console.log('🎮 Pause overlay shown');
  }

  hide(): void {
    if (this.guide.isOpen()) this.guide.close();
    this.stopInputPolling();
    
    if (this.container && this.container.parentNode) {
      this.container.parentNode.removeChild(this.container);
    }
    this.container = null;
    
    // Call the hide callback
    if (this.onHideCallback) {
      this.onHideCallback();
    }
    
    console.log('🎮 Pause overlay hidden');
  }

  isVisible(): boolean {
    return this.container !== null;
  }

  private createOverlay(): void {
    const isMobile = ('ontouchstart' in window) || window.innerWidth < 768;

    this.container = document.createElement('div');
    this.container.id = 'pause-overlay';
    this.container.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      background: rgba(0, 0, 0, 0.75);
      display: flex;
      flex-direction: column;
      justify-content: ${isMobile ? 'flex-start' : 'center'};
      align-items: center;
      ${isMobile ? 'padding-top: 18vh;' : ''}
      /* Top of the stack: above Menu (12100), Inventory (12150), Battle (12200-12300), mobile buttons (12000). */
      z-index: 13000;
      font-family: 'Arial', 'Helvetica', sans-serif;
    `;

    // Title — mirrors the title screen's '.title-main' Storm Gust styling
    const title = document.createElement('div');
    title.textContent = 'PAUSED';
    title.style.cssText = `
      font-family: 'Storm Gust', 'Arial', 'Helvetica', sans-serif;
      font-size: 48px;
      font-weight: 400;
      letter-spacing: 8px;
      line-height: 0.95;
      text-transform: uppercase;
      margin-bottom: 48px;
      background: linear-gradient(180deg, #ffffff 0%, #4a9eff 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
      animation: titlePulse 3s ease-in-out infinite;
      text-shadow: none;
      filter: drop-shadow(0 0 30px rgba(74, 158, 255, 0.8));
    `;
    this.container.appendChild(title);

    // Options container
    const optionsContainer = document.createElement('div');
    optionsContainer.id = 'pause-options';
    optionsContainer.style.cssText = `
      display: flex;
      flex-direction: column;
      gap: 16px;
    `;
    this.container.appendChild(optionsContainer);

    // Render options
    this.renderOptions(optionsContainer);

    document.body.appendChild(this.container);
  }

  private renderOptions(container: HTMLDivElement): void {
    container.innerHTML = '';

    this.options.forEach((option, index) => {
      const optionEl = document.createElement('div');
      optionEl.className = 'pause-option';
      
      // Mirrors the title screen's '.menu-item' text styling
      const isSelected = index === this.selectedIndex;
      optionEl.style.cssText = `
        font-size: 24px;
        letter-spacing: 4px;
        padding: 12px 32px;
        text-transform: uppercase;
        color: ${isSelected ? '#ffffff' : 'rgba(255, 255, 255, 0.35)'};
        text-shadow: ${isSelected ? '0 0 18px rgba(255, 255, 255, 0.5)' : 'none'};
        transform: scale(${isSelected ? '1.05' : '1'});
        transition: all 0.3s ease;
        cursor: pointer;
        text-align: center;
        min-width: 200px;
      `;
      optionEl.textContent = `${isSelected ? '▶ ' : '  '}${option.label}`;
      
      // Mouse hover
      optionEl.addEventListener('mouseenter', () => {
        this.selectedIndex = index;
        this.renderOptions(container);
      });
      
      // Mouse click
      optionEl.addEventListener('click', () => {
        this.selectedIndex = index;
        this.selectCurrentOption();
      });

      // Touch tap (mobile) — use touchend for reliable tap-to-select behavior
      optionEl.addEventListener('touchstart', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.selectedIndex = index;
        this.renderOptions(container);
      }, { passive: false });

      optionEl.addEventListener('touchend', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.selectedIndex = index;
        this.selectCurrentOption();
      }, { passive: false });

      optionEl.addEventListener('touchcancel', (event) => {
        event.preventDefault();
        event.stopPropagation();
      }, { passive: false });

      container.appendChild(optionEl);
    });
  }

  private selectCurrentOption(): void {
    const option = this.options[this.selectedIndex];
    if (option) {
      console.log(`🎮 Pause option selected: ${option.label}`);
      option.action();
    }
  }

  private startInputPolling(): void {
    // Keyboard events
    document.addEventListener('keydown', this.handleKeyDown);

    // Gamepad polling
    this.pollInterval = window.setInterval(() => {
      this.pollGamepad();
    }, 50);
  }

  private stopInputPolling(): void {
    document.removeEventListener('keydown', this.handleKeyDown);
    
    if (this.pollInterval !== null) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.container) return;
    if (this.guide.isOpen()) return; // the guide owns the keyboard while open

    // Stop propagation so main.ts keyboard handlers don't also fire
    event.stopPropagation();

    const optionsContainer = this.container.querySelector('#pause-options') as HTMLDivElement;
    if (!optionsContainer) return;

    switch (event.code) {
      case 'KeyW':
      case 'ArrowUp':
        event.preventDefault();
        this.selectedIndex = (this.selectedIndex - 1 + this.options.length) % this.options.length;
        this.renderOptions(optionsContainer);
        break;

      case 'KeyS':
      case 'ArrowDown':
        event.preventDefault();
        this.selectedIndex = (this.selectedIndex + 1) % this.options.length;
        this.renderOptions(optionsContainer);
        break;

      case 'Enter':
      case 'NumpadEnter':
        event.preventDefault();
        this.selectCurrentOption();
        break;

      case 'Escape':
        event.preventDefault();
        this.hide();
        break;
    }
  };

  private pollGamepad(): void {
    const gamepads = navigator.getGamepads();
    
    if (this.guide.isOpen()) {
      const pad = Array.from(gamepads).find(g => !!g);
      if (pad) this.guide.pollGamepad(pad);
      return;
    }

    for (const gamepad of gamepads) {
      if (!gamepad) continue;

      if (this.waitPadRelease) {
        if (gamepad.buttons[0]?.pressed || gamepad.buttons[1]?.pressed || gamepad.buttons[9]?.pressed) continue;
        this.waitPadRelease = false;
      }

      const now = performance.now();
      if (now - this.lastNavTime < this.NAV_COOLDOWN) continue;

      const optionsContainer = this.container?.querySelector('#pause-options') as HTMLDivElement;
      if (!optionsContainer) continue;

      // D-pad up (button 12) or left stick up
      if (gamepad.buttons[12]?.pressed || gamepad.axes[1] < -0.5) {
        this.selectedIndex = (this.selectedIndex - 1 + this.options.length) % this.options.length;
        this.renderOptions(optionsContainer);
        this.lastNavTime = now;
      }

      // D-pad down (button 13) or left stick down
      if (gamepad.buttons[13]?.pressed || gamepad.axes[1] > 0.5) {
        this.selectedIndex = (this.selectedIndex + 1) % this.options.length;
        this.renderOptions(optionsContainer);
        this.lastNavTime = now;
      }

      // Track Start button release so we don't immediately act on the press that opened the overlay
      if (!gamepad.buttons[9]?.pressed) {
        this.startButtonReleased = true;
      }

      // A button (button 0) - confirm selection
      if (gamepad.buttons[0]?.pressed) {
        this.selectCurrentOption();
        this.lastNavTime = now;
      }

      // Start button (button 9) - resume, but only after it was released first
      if (gamepad.buttons[9]?.pressed && this.startButtonReleased) {
        this.hide();
        this.lastNavTime = now;
      }

      // B button (button 1) - resume/back
      if (gamepad.buttons[1]?.pressed) {
        this.hide();
        this.lastNavTime = now;
      }
    }
  }

  dispose(): void {
    this.hide();
  }
}
