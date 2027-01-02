/**
 * A person as eleven points held by sticks (Verlet), so a body a car hits
 * folds at the hips, rolls onto the hood, slides up the windscreen and over
 * the roof, then drops, bounces and slides along the road like a real body.
 */
import type { Mover } from "./life";

export const HEAD = 0;
export const NECK = 1;
export const PELVIS = 2;
export const L_SH = 3;
export const R_SH = 4;
export const L_HAND = 5;
export const R_HAND = 6;
export const L_HIP = 7;
export const R_HIP = 8;
export const L_FOOT = 9;
export const R_FOOT = 10;
const N = 11;

/** Standing pose in model space (x right, y up, z forward), in metres for a body of height scale 1. */
const POSE: Array<[number, number, number]> = [
  [0, 1.68, 0], // head
  [0, 1.45, 0], // neck
  [0, 0.92, 0], // pelvis
  [-0.2, 1.42, 0],
  [0.2, 1.42, 0],
  [-0.22, 0.79, 0.02],
  [0.22, 0.79, 0.02],
  [-0.095, 0.92, 0],
  [0.095, 0.92, 0],
  [-0.1, 0.06, 0.05],
  [0.1, 0.06, 0.05],
];

/** Pairs held at their rest length. The torso is braced so it stays a box. */
const STICKS: Array<[number, number, number]> = [
  [HEAD, NECK, 1],
  [NECK, PELVIS, 1],
  [L_SH, R_SH, 1],
  [NECK, L_SH, 1],
  [NECK, R_SH, 1],
  [L_SH, PELVIS, 1],
  [R_SH, PELVIS, 1],
  [L_HIP, R_HIP, 1],
  [PELVIS, L_HIP, 1],
  [PELVIS, R_HIP, 1],
  [L_HIP, NECK, 1],
  [R_HIP, NECK, 1],
  [HEAD, PELVIS, 1],
  [HEAD, L_SH, 1],
  [HEAD, R_SH, 1],
  [L_SH, L_HAND, 1],
  [R_SH, R_HAND, 1],
  [L_HIP, L_FOOT, 1],
  [R_HIP, R_FOOT, 1],
  // Soft limits: a hand cannot fold back through the chest, a foot not up past the hip.
  [L_HAND, PELVIS, 0.25],
  [R_HAND, PELVIS, 0.25],
  [L_FOOT, NECK, 0.25],
  [R_FOOT, NECK, 0.25],
];

const GRAVITY = 9.8;
/** A car's body as heights along its length: hood, windscreen, roof, trunk. */
const CAR_HALF_LEN = 2.25;
const CAR_HALF_W = 0.95;
function carTop(u: number): number {
  if (u > 1.05) return 0.88; // hood
  if (u > 0.25) return 0.88 + ((1.05 - u) / 0.8) * 0.55; // windscreen ramp
  if (u > -1.1) return 1.43; // roof
  if (u > -1.5) return 1.43 - ((-1.1 - u) / 0.4) * 0.5; // rear screen
  return 0.93; // trunk
}

export class Ragdoll {
  readonly p = new Float32Array(N * 3);
  private q = new Float32Array(N * 3);
  private rest: number[] = [];
  /** Seconds the body has lain nearly still on the ground. */
  still = 0;
  age = 0;

  /** Build the body standing at (x, z), facing yaw, scaled by height. */
  constructor(x: number, z: number, yaw: number, height: number) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    for (let i = 0; i < N; i++) {
      const [px, py, pz] = POSE[i];
      // Model +z faces along yaw (atan2 of x over z), so rotate by yaw about y.
      const wx = px * c + pz * s;
      const wz = -px * s + pz * c;
      this.p[i * 3] = this.q[i * 3] = x + wx * height;
      this.p[i * 3 + 1] = this.q[i * 3 + 1] = py * height;
      this.p[i * 3 + 2] = this.q[i * 3 + 2] = z + wz * height;
    }
    for (const [a, b] of STICKS) this.rest.push(this.dist(a, b));
  }

  private dist(a: number, b: number) {
    const p = this.p;
    return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  }

  /** Give every point a starting velocity (m/s), for a shove from a car. */
  push(vx: number, vy: number, vz: number, dt: number) {
    for (let i = 0; i < N; i++) {
      this.q[i * 3] -= vx * dt;
      this.q[i * 3 + 1] -= vy * dt;
      this.q[i * 3 + 2] -= vz * dt;
    }
  }

  /** Centre of the body (the pelvis). */
  get x() {
    return this.p[PELVIS * 3];
  }
  get z() {
    return this.p[PELVIS * 3 + 2];
  }

  step(dt: number, cars: readonly Mover[]) {
    this.age += dt;
    const p = this.p;
    const q = this.q;
    let motion = 0;
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      const vx = (p[k] - q[k]) * 0.998;
      const vy = p[k + 1] - q[k + 1];
      const vz = (p[k + 2] - q[k + 2]) * 0.998;
      q[k] = p[k];
      q[k + 1] = p[k + 1];
      q[k + 2] = p[k + 2];
      p[k] += vx;
      p[k + 1] += vy - GRAVITY * dt * dt;
      p[k + 2] += vz;
      motion += Math.abs(vx) + Math.abs(vy) + Math.abs(vz);
    }
    for (let it = 0; it < 6; it++) {
      STICKS.forEach(([a, b, stiff], s) => {
        const ka = a * 3;
        const kb = b * 3;
        const dx = p[kb] - p[ka];
        const dy = p[kb + 1] - p[ka + 1];
        const dz = p[kb + 2] - p[ka + 2];
        const d = Math.hypot(dx, dy, dz) || 1e-6;
        const rest = this.rest[s];
        // Soft limits only stop the pair getting closer than most of its rest length.
        if (stiff < 1 && d > rest * 0.6) return;
        const target = stiff < 1 ? rest * 0.6 : rest;
        const f = ((d - target) / d) * 0.5 * (stiff < 1 ? 0.5 : 1);
        p[ka] += dx * f;
        p[ka + 1] += dy * f;
        p[ka + 2] += dz * f;
        p[kb] -= dx * f;
        p[kb + 1] -= dy * f;
        p[kb + 2] -= dz * f;
      });
      for (const c of cars) this.pushOutOfCar(c, dt);
      this.ground();
    }
    // Nearly still on the ground for a while: the body has come to rest.
    const grounded = p[PELVIS * 3 + 1] < 0.35;
    if (grounded && motion < 0.02) this.still += dt;
    else this.still = 0;
  }

  /** Points under the road come up, and slide to a stop with friction. */
  private ground() {
    const p = this.p;
    const q = this.q;
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      const floor = i === HEAD ? 0.11 : 0.06;
      if (p[k + 1] < floor) {
        p[k + 1] = floor;
        // Friction: the point keeps only part of its sliding speed.
        q[k] = p[k] - (p[k] - q[k]) * 0.82;
        q[k + 2] = p[k + 2] - (p[k + 2] - q[k + 2]) * 0.82;
        // A small bounce.
        if (q[k + 1] < floor) q[k + 1] = floor + (floor - q[k + 1]) * 0.25;
      }
    }
  }

  /**
   * Any point inside a car's body is pushed out to the nearest face, and picks
   * up that face's speed through friction. That is what scoops a body onto the
   * hood and carries it up the windscreen.
   */
  private pushOutOfCar(c: Mover, dt: number) {
    const p = this.p;
    const q = this.q;
    const dx0 = this.x - c.x;
    const dz0 = this.z - c.z;
    if (dx0 * dx0 + dz0 * dz0 > 16) return;
    const fx = Math.cos(c.heading);
    const fz = Math.sin(c.heading);
    for (let i = 0; i < N; i++) {
      const k = i * 3;
      const dx = p[k] - c.x;
      const dz = p[k + 2] - c.z;
      const u = dx * fx + dz * fz;
      const w = -dx * fz + dz * fx;
      const y = p[k + 1];
      if (Math.abs(u) >= CAR_HALF_LEN || Math.abs(w) >= CAR_HALF_W) continue;
      const top = carTop(u);
      if (y >= top || y < 0.18) continue;
      // How far to each face: up through the top, out of the front, back or sides.
      const up = top - y;
      const front = CAR_HALF_LEN - u;
      const back = u + CAR_HALF_LEN;
      const side = CAR_HALF_W - Math.abs(w);
      const least = Math.min(up, front, back, side);
      let nu = 0;
      let nw = 0;
      if (least === up) p[k + 1] = top;
      else if (least === front) nu = front;
      else if (least === back) nu = -back;
      else nw = Math.sign(w || 1) * side;
      p[k] += fx * nu - fz * nw;
      p[k + 2] += fz * nu + fx * nw;
      // Friction with the car's skin: the point's sideways speed moves toward the car's.
      const cvx = c.vx * dt;
      const cvz = c.vz * dt;
      const vx = p[k] - q[k];
      const vz = p[k + 2] - q[k + 2];
      const grip = least === up ? 0.35 : 0.7;
      q[k] = p[k] - (vx + (cvx - vx) * grip);
      q[k + 2] = p[k + 2] - (vz + (cvz - vz) * grip);
      // Riding up the windscreen lifts the body a little.
      if (least === up && u > 0.25 && u < 1.05) {
        const along = (vx - cvx) * fx + (vz - cvz) * fz;
        if (along < 0) q[k + 1] = Math.min(q[k + 1], p[k + 1] + along * 0.6);
      }
    }
  }
}
