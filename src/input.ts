export type Control = 'tilt' | 'touch';
export type TiltResult = 'ok' | 'denied' | 'missing';

const DEAD = 1.8; // degrees ignored around neutral
const FULL = 19; // degrees for a full turn
const TAP_TIME = 0.2; // s: a shorter press that stays put is a tap
const TAP_SLOP = 12; // px
const HOLD_DELAY = TAP_TIME; // s before a still finger counts as "hold this side"
const DRAG_START = 7; // px
const DRAG_FULL = 38; // px
const RAD = Math.PI / 180;
const MOUSE = -2; // touches count from 0, and -1 is no finger at all

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

type OrientationCtor = typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> };
const orientationCtor = () => (window as any).DeviceOrientationEvent as OrientationCtor | undefined;

export const hasTouch = () => navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
export const tiltPossible = () => !!orientationCtor() && hasTouch();

/** Steering from -1 to 1. Touch and keys always work, tilt only when it is the chosen control. */
export class Input {
  control: Control = 'touch';
  steer = 0;
  /**
   * How much of the way across the piste goes up the screen. 0: only left and right
   * count. Seen from the side, dragging up means the same as dragging right.
   */
  slant = 0;
  /** Called when tilt was chosen but the device sends nothing. */
  onTiltSilent: (() => void) | null = null;
  /** A short press that did not steer. */
  onTap: (() => void) | null = null;
  onFinger: ((x: number, y: number, steer: number) => void) | null = null;
  /** Something just moved: for whoever cannot wait for the next frame. */
  onChange: (() => void) | null = null;

  // Tilt
  private listening = false;
  private roll = 0;
  private neutral = 0;
  private needNeutral = true;
  private gotTilt = false;
  private silence = -1;
  private tilt = 0;
  /** How soon the steering follows the phone. More: sooner, and more nervous. */
  tiltSpeed = 18;

  // Finger
  private finger = -1;
  private start = 0;
  private x = 0;
  private y = 0;
  private dragging = false;
  private held = 0;
  private touch = 0;
  private presses = new Map<number, { x: number; y: number; at: number; still: boolean }>();
  private lastTap = -1000;

  private left = false;
  private right = false;
  private up = false;
  private down = false;

  constructor(surface: HTMLElement) {
    // Phones: touch events, because Safari may cancel a pointer halfway through a slide to
    // use the gesture itself. Refusing the default action keeps it for the game.
    const touches = (use: (id: number, x: number, y: number, at: number) => void) => (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
      for (const t of e.changedTouches) use(t.identifier, t.clientX, t.clientY, e.timeStamp);
    };
    const active = { passive: false };
    surface.addEventListener('touchstart', (e) => {
      // A finger whose end was never announced must not keep the steering.
      const here = new Set([...e.touches].map((t) => t.identifier));
      for (const id of [...this.presses.keys()]) if (id !== MOUSE && !here.has(id)) this.lift(id, false, 0);
    }, active);
    surface.addEventListener('touchstart', touches((id, x, y, at) => this.press(id, x, y, at)), active);
    surface.addEventListener('touchmove', touches((id, x, y) => this.slide(id, x, y)), active);
    surface.addEventListener('touchend', touches((id, _x, _y, at) => this.lift(id, true, at)), active);
    surface.addEventListener('touchcancel', touches((id) => this.lift(id, false, 0)), active);

    // Mouse and pen. Fingers also arrive as pointers, and those were just handled.
    const pointer = (use: (e: PointerEvent) => void) => (e: PointerEvent) => { if (e.pointerType !== 'touch') use(e); };
    surface.addEventListener('pointerdown', pointer((e) => {
      if (e.button !== 0) return;
      this.press(MOUSE, e.clientX, e.clientY, e.timeStamp);
      try { surface.setPointerCapture(e.pointerId); } catch { /* synthetic pointers cannot be captured */ }
    }));
    surface.addEventListener('pointermove', pointer((e) => this.slide(MOUSE, e.clientX, e.clientY)));
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      surface.addEventListener(name, pointer((e) => this.lift(MOUSE, e.type === 'pointerup', e.timeStamp)));
    }

    const key = (down: boolean) => (e: KeyboardEvent) => {
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.left = down;
      else if (e.code === 'ArrowRight' || e.code === 'KeyD') this.right = down;
      else if (this.slant && (e.code === 'ArrowUp' || e.code === 'KeyW')) this.up = down;
      else if (this.slant && (e.code === 'ArrowDown' || e.code === 'KeyS')) this.down = down;
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key(true));
    window.addEventListener('keyup', key(false));
    window.addEventListener('blur', () => this.release());

    const turned = () => this.calibrate();
    window.addEventListener('orientationchange', turned);
    screen.orientation?.addEventListener?.('change', turned);
  }

  private press(id: number, x: number, y: number, at: number) {
    // Any finger can tap, even while another one steers.
    this.presses.set(id, { x, y, at, still: true });
    if (this.finger === -1) this.steerWith(id, x, y);
  }

  private steerWith(id: number, x: number, y: number) {
    this.finger = id;
    this.x = x;
    this.y = y;
    this.start = this.across;
    this.dragging = false;
    this.held = 0;
  }

  private slide(id: number, x: number, y: number) {
    const press = this.presses.get(id);
    if (!press) return;
    if (press.still && Math.hypot(x - press.x, y - press.y) > TAP_SLOP) {
      press.still = false;
      // The finger that slides is the one that steers, not the one holding the phone.
      if (id !== this.finger && !this.dragging) this.steerWith(id, press.x, press.y);
    }
    if (id !== this.finger) return;
    this.x = x;
    this.y = y;
    this.onChange?.();
  }

  private lift(id: number, isDone: boolean, at: number) {
    const press = this.presses.get(id);
    this.presses.delete(id);
    const steered = id === this.finger && this.steering;
    if (id === this.finger) this.finger = -1;
    if (!isDone || !press?.still || steered || at - press.at > TAP_TIME * 1000) return;
    // Two fingers landing together are one tap.
    if (at - this.lastTap < 70) return;
    this.lastTap = at;
    this.onTap?.();
  }

  /**
   * Must run directly inside a tap handler: iOS only shows its permission
   * dialog when requestPermission() is called from a user gesture.
   */
  enableTilt(): Promise<TiltResult> {
    const ctor = orientationCtor();
    if (!ctor) return Promise.resolve('missing');
    if (typeof ctor.requestPermission !== 'function') {
      this.listen();
      return Promise.resolve('ok');
    }
    let ask: Promise<string>;
    try {
      ask = ctor.requestPermission();
    } catch {
      return Promise.resolve('denied');
    }
    return ask.then(
      (answer): TiltResult => {
        if (answer !== 'granted') return 'denied';
        this.listen();
        return 'ok';
      },
      (): TiltResult => 'denied',
    );
  }

  private listen() {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('deviceorientation', (e) => {
      if (e.beta === null || e.gamma === null) return;
      this.gotTilt = true;
      const b = e.beta * RAD, g = e.gamma * RAD;
      // Gravity in device axes, then its component along the screen's right edge.
      // Using gravity instead of raw gamma keeps this sane in any grip.
      const gx = Math.cos(b) * Math.sin(g), gy = -Math.sin(b);
      const angle = screen.orientation?.angle ?? (window as any).orientation ?? 0;
      const a = ((angle % 360) + 360) % 360;
      const side = a === 90 ? -gy : a === 270 ? gy : a === 180 ? -gx : gx;
      this.roll = Math.asin(clamp(side, -1, 1)) / RAD;
      if (this.needNeutral) {
        this.neutral = clamp(this.roll, -40, 40);
        this.needNeutral = false;
      }
      this.onChange?.();
    });
  }

  /** The current grip becomes "straight ahead". */
  calibrate() {
    this.needNeutral = true;
    this.tilt = 0;
  }

  /** Called when a run starts or resumes. A race keeps the finger that was already waiting. */
  begin(keepsFinger = false) {
    if (!keepsFinger) this.release();
    this.calibrate();
    if (this.gotTilt) {
      // A phone held still sends no events, so start from its last known angle.
      this.neutral = clamp(this.roll, -40, 40);
      this.needNeutral = false;
    }
    this.silence = this.control === 'tilt' && !this.gotTilt ? 0 : -1;
  }

  /** Where the finger is along the way across the piste, in pixels. */
  private get across() {
    return this.x - this.y * this.slant;
  }

  /** The finger is turning, not just resting or tapping. */
  private get steering() {
    return this.dragging || this.held > HOLD_DELAY;
  }

  release() {
    this.presses.clear(); // a press that began on another screen is not a tap
    this.finger = -1;
    this.left = this.right = this.up = this.down = false;
    this.touch = 0;
  }

  update(dt: number) {
    if (this.silence >= 0) {
      this.silence += dt;
      if (this.gotTilt) this.silence = -1;
      else if (this.silence > 1) {
        this.silence = -1;
        this.control = 'touch';
        this.onTiltSilent?.();
      }
    }

    if (this.finger !== -1) {
      this.held += dt;
      if (!this.dragging && Math.abs(this.across - this.start) > DRAG_START) {
        this.dragging = true;
        // Coming from a held side, keep that amount of turn as the starting point.
        this.start = this.held > HOLD_DELAY ? this.across - this.touch * DRAG_FULL : this.start;
      }
      if (this.dragging) {
        // The anchor trails the finger so turning back is always immediate.
        const reach = DRAG_FULL;
        this.start = clamp(this.start, this.across - reach, this.across + reach);
        this.touch = clamp((this.across - this.start) / DRAG_FULL, -1, 1);
      } else if (this.held > HOLD_DELAY) {
        const side = this.across < (window.innerWidth - window.innerHeight * this.slant) / 2 ? -1 : 1;
        // Quick to bite, to make up for the time spent telling a hold from a tap.
        this.touch += (side * 0.85 - this.touch) * (1 - Math.exp(-17 * dt));
      } else {
        this.touch *= Math.exp(-22 * dt);
      }
      if (this.steering) this.onFinger?.(this.x, this.y, this.touch);
      else this.onFinger?.(-1, -1, 0);
    } else {
      this.touch *= Math.exp(-22 * dt);
      this.onFinger?.(-1, -1, 0);
    }

    let target = 0;
    if (this.control === 'tilt' && this.listening && !this.needNeutral) {
      const d = this.roll - this.neutral;
      const m = clamp((Math.abs(d) - DEAD) / (FULL - DEAD), 0, 1);
      target = Math.sign(d) * Math.pow(m, 1.1);
    }
    this.tilt += (target - this.tilt) * (1 - Math.exp(-this.tiltSpeed * dt));

    const keys = (this.right || this.up ? 1 : 0) - (this.left || this.down ? 1 : 0);
    this.steer = keys || ((this.finger !== -1 && this.steering) || Math.abs(this.touch) > 0.02 ? this.touch : this.tilt);
  }
}
