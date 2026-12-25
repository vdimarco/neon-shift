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
  /** The screen's "up", smoothed so the sensor's shake does not reach the wheel. */
  private up: [number, number] | null = null;
  /** When the current centre began to settle. */
  private settleFrom = 0;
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
    const now = performance.now();
    const dt = this.lastAt ? Math.min(0.1, Math.max(0.004, (now - this.lastAt) / 1000)) : 0.016;
    this.lastAt = now;
    this.live = true;
    // Low-pass the direction itself, about 0.1 s, which steadies the angle far better than smoothing the output.
    const k = 1 - Math.exp(-dt / 0.1);
    if (!this.up) this.up = [sx / n, sy / n];
    else {
      const ux = this.up[0] + (sx / n - this.up[0]) * k;
      const uy = this.up[1] + (sy / n - this.up[1]) * k;
      const m = Math.hypot(ux, uy) || 1;
      this.up = [ux / m, uy / m];
    }
    // The centre is where the phone rests over the first third of a second, not one shaky reading.
    if (!this.ref) {
      if (!this.settleFrom) this.settleFrom = now;
      if (now - this.settleFrom < 300) {
        this.value = 0;
        return;
      }
      this.ref = [this.up[0], this.up[1]];
    }
    const [rx, ry] = this.ref;
    const [ux, uy] = this.up;
    // Signed angle from the held position, counter-clockwise positive on the screen.
    const deg = (Math.atan2(rx * uy - ry * ux, rx * ux + ry * uy) * 180) / Math.PI;
    // A wider dead zone and a gentle curve: small wobbles do nothing, a real turn of the wrist steers.
    const dead = 4;
    const span = 30;
    const x = Math.abs(deg) < dead ? 0 : Math.min(1, (Math.abs(deg) - dead) / span);
    this.value = Math.sign(deg) * Math.pow(x, 1.5);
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
    this.recenter();
    window.addEventListener("devicemotion", this.onMotion);
  }

  stop() {
    this.on = false;
    this.live = false;
    this.value = 0;
    window.removeEventListener("devicemotion", this.onMotion);
  }

  /** Hold the phone the new way and call this: that pose steers straight once it settles. */
  recenter() {
    this.ref = null;
    this.settleFrom = 0;
    this.value = 0;
  }

  /** Readings stopped (a page in a frame, or no sensor): fall back to the pad. */
  get active(): boolean {
    return this.on && this.live && performance.now() - this.lastAt < 1000;
  }
}

/**
 * On-screen controls for phones and tablets. Driving: drag anywhere to steer, pedals
 * on the right. On foot: drag on the right half to walk, drag anywhere else to look.
 */
class Touch {
  steer = 0;
  /** On foot: the walk stick, x right and y forward. */
  walk = { x: 0, y: 0 };
  /** On foot: view turn piled up since the last read, in radians. */
  look = 0;
  private onFoot = false;
  private walkId: number | null = null;
  private walkX0 = 0;
  private walkY0 = 0;
  private lookId: number | null = null;
  private lookX = 0;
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
    const walkRange = () => Math.min(90, Math.max(56, window.innerWidth * 0.12));
    window.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" || isControl(e.target)) return;
      if (document.body.classList.contains("menu")) return;
      if (this.onFoot) {
        e.preventDefault();
        if (e.clientX > window.innerWidth * 0.5 && this.walkId === null) {
          // The walk ring appears where the thumb lands.
          this.walkId = e.pointerId;
          this.walkX0 = e.clientX;
          this.walkY0 = e.clientY;
          pad.style.left = `${e.clientX}px`;
          pad.style.top = `${e.clientY}px`;
          knob.style.transform = "";
          document.body.classList.add("walking", "walked");
        } else if (this.lookId === null) {
          this.lookId = e.pointerId;
          this.lookX = e.clientX;
        }
        return;
      }
      if (this.stickId !== null) return;
      e.preventDefault();
      this.stickId = e.pointerId;
      this.stickX0 = e.clientX;
      pad.style.left = `${e.clientX}px`;
      pad.style.top = `${e.clientY}px`;
      document.body.classList.add("steering", "steered");
      move(e);
    });
    const move = (e: PointerEvent) => {
      if (e.pointerId === this.walkId) {
        const r = walkRange();
        let dx = (e.clientX - this.walkX0) / r;
        let dy = (e.clientY - this.walkY0) / r;
        const m = Math.hypot(dx, dy);
        if (m > 1) {
          dx /= m;
          dy /= m;
        }
        this.walk = { x: dx, y: -dy };
        knob.style.transform = `translate(${dx * r}px, ${dy * r}px)`;
        return;
      }
      if (e.pointerId === this.lookId) {
        // A drag across the whole screen turns the view about 200 degrees.
        this.look += ((e.clientX - this.lookX) * 3.5) / window.innerWidth;
        this.lookX = e.clientX;
        return;
      }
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
      if (e.pointerId === this.walkId) {
        this.walkId = null;
        this.walk = { x: 0, y: 0 };
        knob.style.transform = "";
        document.body.classList.remove("walking");
        return;
      }
      if (e.pointerId === this.lookId) {
        this.lookId = null;
        return;
      }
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

  /** Switch between the driving and the walking controls. */
  setOnFoot(v: boolean) {
    if (v === this.onFoot) return;
    this.onFoot = v;
    this.stickId = this.walkId = this.lookId = null;
    this.steer = 0;
    this.look = 0;
    this.walk = { x: 0, y: 0 };
    this.gas = this.brake = this.hand = false;
    document.getElementById("knob")?.style.removeProperty("transform");
    const pad = document.getElementById("stick");
    if (pad) pad.style.left = pad.style.top = "";
    document.body.classList.remove("steering", "walking");
    document.body.classList.toggle("onfoot", v);
    const hint = document.querySelector("#stick .hint");
    if (hint) hint.textContent = v ? "drag to walk" : "◀ steer ▶";
    // Back at the wheel, the way the phone is held now steers straight.
    if (!v) this.tilt.recenter();
  }

  takeLook(): number {
    const l = this.look;
    this.look = 0;
    return l;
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
  /** Set each frame from the game, so the controls fit walking or driving. */
  onFoot = false;
  private mouseLook = 0;
  private mouseId: number | null = null;
  private mouseX = 0;

  constructor(target: Window) {
    // On foot with a mouse: click and drag to turn the view.
    target.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "mouse" || !this.onFoot) return;
      if (e.target instanceof Element && e.target.closest("button, a, input, .overlay")) return;
      this.mouseId = e.pointerId;
      this.mouseX = e.clientX;
    });
    target.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.mouseId) return;
      this.mouseLook += (e.clientX - this.mouseX) * 0.006;
      this.mouseX = e.clientX;
    });
    const up = (e: PointerEvent) => {
      if (e.pointerId === this.mouseId) this.mouseId = null;
    };
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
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
    let look = this.mouseLook;
    this.mouseLook = 0;
    let walk: { x: number; y: number } | undefined;
    const t = this.touch;
    if (t.active) {
      t.setOnFoot(this.onFoot);
      document.body.classList.toggle("autogas", this.autoGasOn);
    }
    if (t.active && this.onFoot) {
      document.body.classList.remove("tilting");
      look += t.takeLook();
      if (t.walk.x || t.walk.y) walk = t.walk;
      // Pushing the walk ring to its edge breaks into a run.
      if (Math.hypot(t.walk.x, t.walk.y) > 0.92) handbrake = true;
      if (t.takeCar()) exit = true;
    } else if (t.active) {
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
      if (this.onFoot) {
        // Left stick walks, right stick looks.
        const y = -(pad.axes[1] ?? 0);
        if (Math.hypot(x, y) > 0.15) walk = { x, y };
        if (Math.hypot(x, y) > 0.92) handbrake = true;
        const rx = pad.axes[2] ?? 0;
        if (Math.abs(rx) > 0.15) look += (rx * 2.6) / 60;
      }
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
    return { throttle, steer, handbrake, swap, exit, assist, autoGas, look, walk };
  }

  assistOn = typeof location === "undefined" || new URLSearchParams(location.search).get("assist") !== "0";
  autoGasOn = typeof location === "undefined" || new URLSearchParams(location.search).get("autogas") !== "0";
}
