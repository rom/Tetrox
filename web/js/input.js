// Keyboard and touch input with DAS (delayed auto shift) / ARR (auto repeat
// rate) handling for horizontal movement.

export class Input {
  /**
   * @param {object} o
   * @param {() => object} o.getSettings  returns the live settings object
   * @param {(action: string) => void} o.onAction  discrete actions
   * @param {(on: boolean) => void} o.onSoftDrop
   * @param {() => boolean} o.isActive  whether gameplay input should be handled
   */
  constructor(o) {
    this.o = o;
    this.held = new Set(); // held action ids
    this.dir = 0; // -1 | 0 | 1 current horizontal direction (last pressed wins)
    this.dasTimer = 0;
    this.arrTimer = 0;
    this.dasCharged = false;
    this.capture = null; // key rebinding callback
    this.onKeyDown = this.onKeyDown.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', () => this.releaseAll());
  }

  /** Next key press is passed to cb instead of the game (for rebinding). */
  captureNext(cb) {
    this.capture = cb;
  }

  actionsFor(code) {
    const keys = this.o.getSettings().keys;
    const out = [];
    for (const [action, codes] of Object.entries(keys)) if (codes.includes(code)) out.push(action);
    return out;
  }

  onKeyDown(e) {
    if (this.capture) {
      e.preventDefault();
      e.stopPropagation();
      const cb = this.capture;
      this.capture = null;
      cb(e.code);
      return;
    }
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    const actions = this.actionsFor(e.code);
    if (!actions.length) return;
    if (!this.o.isActive() && !actions.some((a) => a === 'pause' || a === 'mute')) return;
    e.preventDefault();
    if (e.repeat) return;
    for (const a of actions) this.press(a);
  }

  onKeyUp(e) {
    for (const a of this.actionsFor(e.code)) this.release(a);
  }

  press(action) {
    if (this.held.has(action)) return;
    this.held.add(action);
    switch (action) {
      case 'left':
      case 'right':
        this.dir = action === 'left' ? -1 : 1;
        this.dasTimer = 0;
        this.arrTimer = 0;
        this.dasCharged = false;
        this.o.onAction(action);
        break;
      case 'softDrop':
        this.o.onSoftDrop(true);
        break;
      default:
        this.o.onAction(action);
    }
  }

  release(action) {
    if (!this.held.delete(action)) return;
    if (action === 'left' || action === 'right') {
      // Fall back to the other direction if it is still held.
      const other = action === 'left' ? 'right' : 'left';
      if (this.held.has(other)) {
        this.dir = other === 'left' ? -1 : 1;
        this.dasTimer = 0;
        this.dasCharged = false;
      } else this.dir = 0;
    } else if (action === 'softDrop') {
      this.o.onSoftDrop(false);
    }
  }

  releaseAll() {
    for (const a of [...this.held]) this.release(a);
  }

  /** Advance auto-repeat timers; call once per frame. */
  update(dt) {
    if (!this.dir || !this.o.isActive()) return;
    const { das, arr } = this.o.getSettings();
    const action = this.dir < 0 ? 'left' : 'right';
    if (!this.dasCharged) {
      this.dasTimer += dt;
      if (this.dasTimer < das) return;
      this.dasCharged = true;
      this.arrTimer = arr; // first repeat immediately when DAS charges
    }
    if (arr <= 0) {
      for (let i = 0; i < 10; i++) this.o.onAction(action, true);
      return;
    }
    this.arrTimer += dt;
    let guard = 10;
    while (this.arrTimer >= arr && guard-- > 0) {
      this.arrTimer -= arr;
      this.o.onAction(action, true);
    }
  }

  /** Wire on-screen touch buttons (elements with data-action). */
  bindTouch(root) {
    for (const el of root.querySelectorAll('[data-action]')) {
      const action = el.dataset.action;
      const down = (e) => {
        e.preventDefault();
        el.classList.add('pressed');
        this.press(action);
      };
      const up = (e) => {
        e.preventDefault();
        el.classList.remove('pressed');
        this.release(action);
      };
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', up);
    }
  }
}
