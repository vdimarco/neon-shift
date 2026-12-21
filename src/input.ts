import { PlayerInput } from "./sim/game";

/** On-screen controls for phones and tablets: a steering pad on the left, pedals on the right. */
class Touch {
  steer = 0;
  gas = false;
  brake = false;
  hand = false;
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
    const pad = document.getElementById("stick")!;
    const knob = document.getElementById("knob")!;
    const range = () => pad.clientWidth * 0.42;
    pad.addEventListener("pointerdown", (e) => {
      this.stickId = e.pointerId;
      this.stickX0 = pad.getBoundingClientRect().left + pad.clientWidth / 2;
      pad.setPointerCapture(e.pointerId);
      move(e);
    });
    const move = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      const dx = Math.max(-1, Math.min(1, (e.clientX - this.stickX0) / range()));
      this.steer = Math.abs(dx) < 0.08 ? 0 : dx;
      knob.style.transform = `translateX(${dx * range()}px)`;
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      this.stickId = null;
      this.steer = 0;
      knob.style.transform = "";
    };
    pad.addEventListener("pointermove", move);
    pad.addEventListener("pointerup", end);
    pad.addEventListener("pointercancel", end);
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
      if (t.steer) steer = t.steer;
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
    return { throttle, steer, handbrake, swap, exit };
  }
}
