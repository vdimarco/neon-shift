import { PlayerInput } from "./sim/game";

/**
 * Tilt steering from the phone's motion sensor. It reads which way is up on the
 * screen and steers by how far the phone turns from where it was held when
 * tilt came on, like a steering wheel. Both signs of the sensor's numbers (they
 * differ between phones) give the same answer, since only the angle between two
 * readings is used.
 */
class Tilt {
  /** -1..1, positive turns right. */
  value = 0;
  /** True once the sensor has sent readings since tilt came on. */
  live = false;
  wanted = true;
  private on = false;
  private ref: [number, number] | null = null;
  private lastAt = 0;
  private readonly onMotion = (e: DeviceMotionEvent) => {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null || g.y == null) return;
    const a = (((screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0) as number) * Math.PI) / 180;
    // Device axes to screen axes.
    const sx = g.x * Math.cos(a) + g.y * Math.sin(a);
    const sy = -g.x * Math.sin(a) + g.y * Math.cos(a);
    const n = Math.hypot(sx, sy);
    if (n < 2) return; // Phone nearly flat: no clear "up" on the screen, keep the last value.
    const ux = sx / n;
    const uy = sy / n;
    if (!this.ref) this.ref = [ux, uy];
    const [rx, ry] = this.ref;
    // Signed angle from the held position, counter-clockwise positive on the screen.
    const ang = Math.atan2(rx * uy - ry * ux, rx * ux + ry * uy);
    const deg = (ang * 180) / Math.PI;
    const dead = 2.5;
    const span = 24;
    const t = Math.abs(deg) < dead ? 0 : Math.sign(deg) * Math.min(1, (Math.abs(deg) - dead) / span);
    // Smooth out the sensor's shake.
    this.value += (t - this.value) * 0.35;
    this.live = true;
    this.lastAt = performance.now();
  };

  /** Needs a tap first on iPhones, which ask the player for the sensor. */
  async start(): Promise<void> {
    if (this.on || typeof DeviceMotionEvent === "undefined") return;
    const ask = (DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission;
    if (ask) {
      try {
        if ((await ask()) !== "granted") return;
      } catch {
        return;
      }
    }
    this.on = true;
    this.ref = null;
    window.addEventListener("devicemotion", this.onMotion);
  }

  stop() {
    this.on = false;
    this.live = false;
    this.value = 0;
    window.removeEventListener("devicemotion", this.onMotion);
  }

  /** Hold the phone the new way and call this: that pose steers straight. */
  recenter() {
    this.ref = null;
    this.value = 0;
  }

  /** Readings stopped (a page in a frame, or no sensor): fall back to the pad. */
  get active(): boolean {
    return this.on && this.live && performance.now() - this.lastAt < 1000;
  }
}

/** On-screen controls for phones and tablets: drag anywhere to steer, pedals on the right. */
class Touch {
  steer = 0;
  gas = false;
  brake = false;
  hand = false;
  readonly tilt = new Tilt();
  private swapTaps = 0;
  private carTaps = 0;
  private stickId: number | null = null;
  private stickX0 = 0;
  readonly active: boolean;

  constructor() {
    const root = document.getElementById("touch");
    this.active = !!root && (matchMedia("(pointer: coarse)").matches || "ontouchstart" in window);
    if (!root || !this.active) return;
    document.body.classList.add("touch");
    // Tilt steering starts with the first touch, since iPhones only ask for the sensor on a tap.
    const firstTouch = () => {
      if (this.tilt.wanted) void this.tilt.start();
      document.removeEventListener("pointerdown", firstTouch, true);
    };
    document.addEventListener("pointerdown", firstTouch, true);
    const tiltBtn = document.getElementById("tiltbtn");
    tiltBtn?.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.tilt.active) {
        // A tap while tilting recenters; a long press turns tilt off.
        this.tilt.recenter();
        const off = setTimeout(() => {
          this.tilt.wanted = false;
          this.tilt.stop();
        }, 600);
        const up = () => {
          clearTimeout(off);
          tiltBtn.removeEventListener("pointerup", up);
        };
        tiltBtn.addEventListener("pointerup", up);
      } else {
        this.tilt.wanted = true;
        void this.tilt.start().then(() => this.tilt.recenter());
      }
    });
    // Steer by dragging anywhere on the screen that is not a button. The ring
    // appears where the thumb lands, and steering starts from that point.
    const pad = document.getElementById("stick")!;
    const knob = document.getElementById("knob")!;
    const range = () => Math.min(150, Math.max(70, window.innerWidth * 0.16));
    const isControl = (t: EventTarget | null) =>
      t instanceof Element && !!t.closest("button, a, input, .overlay, #pedals");
    window.addEventListener("pointerdown", (e) => {
      if (this.stickId !== null || e.pointerType === "mouse" || isControl(e.target)) return;
      if (document.body.classList.contains("menu")) return;
      e.preventDefault();
      this.stickId = e.pointerId;
      this.stickX0 = e.clientX;
      pad.style.left = `${e.clientX}px`;
      pad.style.top = `${e.clientY}px`;
      document.body.classList.add("steering", "steered");
      move(e);
    });
    const move = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      let dx = (e.clientX - this.stickX0) / range();
      // Past full lock, the centre follows the thumb, so turning back is instant.
      if (Math.abs(dx) > 1) {
        this.stickX0 = e.clientX - Math.sign(dx) * range();
        pad.style.left = `${this.stickX0}px`;
        dx = Math.sign(dx);
      }
      // Fine control near the middle, full lock at the edge.
      this.steer = Math.abs(dx) < 0.05 ? 0 : Math.sign(dx) * Math.pow(Math.abs(dx), 1.4);
      knob.style.transform = `translateX(${dx * range()}px)`;
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      this.stickId = null;
      this.steer = 0;
      knob.style.transform = "";
      document.body.classList.remove("steering");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    const hold = (id: string, set: (v: boolean) => void) => {
      const el = document.getElementById(id)!;
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        el.classList.add("down");
        set(true);
        navigator.vibrate?.(8);
      });
      const off = () => {
        el.classList.remove("down");
        set(false);
      };
      el.addEventListener("pointerup", off);
      el.addEventListener("pointercancel", off);
      el.addEventListener("lostpointercapture", off);
    };
    hold("gas", (v) => (this.gas = v));
    hold("brake", (v) => (this.brake = v));
    hold("hand", (v) => (this.hand = v));
    document.getElementById("carbtn")!.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.carTaps++;
    });
    document.getElementById("swapbtn")!.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.swapTaps++;
    });
  }

  /** Steering for this frame: tilt when the sensor is live, the pad when a thumb is on it. */
  steering(): number {
    if (this.stickId !== null) return this.steer;
    if (this.tilt.active) return this.tilt.value;
    return this.steer;
  }

  takeCar(): boolean {
    if (this.carTaps > 0) {
      this.carTaps = 0;
      return true;
    }
    return false;
  }

  takeSwap(): boolean {
    if (this.swapTaps > 0) {
      this.swapTaps = 0;
      return true;
    }
    return false;
  }
}

/** Keyboard, gamepad and touch input, merged into one PlayerInput each frame. */
export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  readonly touch = new Touch();
  private padY = false;

  constructor(target: Window) {
    target.addEventListener("keydown", (e) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
      const k = e.key.toLowerCase();
      if (!this.keys.has(k)) this.pressed.add(k);
      this.keys.add(k);
    });
    target.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    target.addEventListener("blur", () => this.keys.clear());
  }

  /** True once per key press. */
  tapped(key: string): boolean {
    const k = key.toLowerCase();
    if (this.pressed.has(k)) {
      this.pressed.delete(k);
      return true;
    }
    return false;
  }

  clearTaps() {
    this.pressed.clear();
  }

  read(): PlayerInput {
    const k = this.keys;
    let throttle = (k.has("w") || k.has("arrowup") ? 1 : 0) - (k.has("s") || k.has("arrowdown") ? 1 : 0);
    // Screen left is -x. Heading grows clockwise on screen, so right steers positive.
    let steer = (k.has("d") || k.has("arrowright") ? 1 : 0) - (k.has("a") || k.has("arrowleft") ? 1 : 0);
    let handbrake = k.has(" ");
    let swap = this.tapped("e");
    let exit = this.tapped("f");
    const t = this.touch;
    if (t.active) {
      if (t.gas || t.brake) throttle = (t.gas ? 1 : 0) - (t.brake ? 1 : 0);
      const ts = t.steering();
      if (ts) steer = ts;
      document.body.classList.toggle("tilting", t.tilt.active);
      if (t.hand) handbrake = true;
      if (t.takeSwap()) swap = true;
      if (t.takeCar()) exit = true;
    }

    const pads = typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    for (const pad of pads) {
      if (!pad) continue;
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.05 || lt > 0.05) throttle = rt - lt;
      const x = pad.axes[0] ?? 0;
      if (Math.abs(x) > 0.15) steer = x;
      if (pad.buttons[0]?.pressed || pad.buttons[5]?.pressed) handbrake = true;
      if (pad.buttons[2]?.pressed) swap = true;
      // Y, once per press.
      const y = !!pad.buttons[3]?.pressed;
      if (y && !this.padY) exit = true;
      this.padY = y;
    }
    // Touch play gets steering help, unless the player turned it off (?assist=0).
    const assist = t.active && this.assistOn;
    // Touch play drives forward by itself unless the player turned it off (?autogas=0).
    const autoGas = t.active && this.autoGasOn;
    return { throttle, steer, handbrake, swap, exit, assist, autoGas };
  }

  assistOn = typeof location === "undefined" || new URLSearchParams(location.search).get("assist") !== "0";
  autoGasOn = typeof location === "undefined" || new URLSearchParams(location.search).get("autogas") !== "0";
}
