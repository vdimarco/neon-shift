import type { City } from "../city/city";
import { FURNITURE, Furniture, FurnitureKind, blockFurniture } from "../city/furniture";
import { Vec2, clamp } from "../core/math";
import type { CarState } from "./car";

/** A car's mass and its turning inertia about its centre (a 4.5 by 1.9 m box of 1400 kg). */
export const CAR_MASS = 1400;
export const CAR_INERTIA = (CAR_MASS * (4.5 * 4.5 + 1.9 * 1.9)) / 12;

/** A piece of street furniture a car knocked down this step. */
export interface StreetHit {
  id: string;
  kind: FurnitureKind;
  x: number;
  z: number;
  /** Where it was pushed, in m/s: the direction it falls or flies. */
  vx: number;
  vz: number;
  how: "fall" | "fly";
}

/** Long things lie along x (benches, shelters) or along the alley (z). */
function axisOf(kind: FurnitureKind): Vec2 {
  if (kind === "bench" || kind === "shelter") return { x: 1, z: 0 };
  return { x: 0, z: 1 };
}

/**
 * The street furniture round the cars, as solid bodies. Lamps and signals stop
 * a car unless it hits them hard; then they snap and fall. Bins and boxes fly.
 */
export class Street {
  private blocks = new Map<string, Furniture[]>();
  private windowKey = "";
  readonly down = new Set<string>();
  readonly hits: StreetHit[] = [];

  constructor(private city: City) {}

  /** Keep the furniture of the blocks in the city's window, and no others. */
  sync() {
    const key = `${this.city.i0},${this.city.j0}`;
    if (key === this.windowKey) return;
    this.windowKey = key;
    const live = new Set<string>();
    for (const b of this.city.blocks) {
      const k = `${b.ix},${b.iz}`;
      live.add(k);
      if (!this.blocks.has(k)) this.blocks.set(k, blockFurniture(this.city, b));
    }
    for (const k of this.blocks.keys()) if (!live.has(k)) this.blocks.delete(k);
  }

  /** Furniture still standing within `reach` metres of a point. */
  near(x: number, z: number, reach: number): Furniture[] {
    const step = this.city.blockSize + this.city.roadWidth;
    const ix = Math.floor((x - this.city.roadWidth) / step);
    const iz = Math.floor((z - this.city.roadWidth) / step);
    const out: Furniture[] = [];
    for (let i = ix - 1; i <= ix + 1; i++) {
      for (let j = iz - 1; j <= iz + 1; j++) {
        const list = this.blocks.get(`${i},${j}`);
        if (!list) continue;
        for (const f of list) {
          if (this.down.has(f.id)) continue;
          if (Math.abs(f.x - x) < reach && Math.abs(f.z - z) < reach) out.push(f);
        }
      }
    }
    return out;
  }

  /**
   * Crash a car (a capsule of `radius` and `half` along its heading) into the
   * furniture. Returns the hardest closing speed, for damage and sound.
   */
  collide(car: CarState, radius: number, half: number): number {
    let worst = 0;
    const fx = Math.cos(car.heading);
    const fz = Math.sin(car.heading);
    for (const f of this.near(car.pos.x, car.pos.z, radius + half + 2.5)) {
      const body = FURNITURE[f.kind];
      const ax = axisOf(f.kind);
      const fh = body.half ?? 0;
      // Closest points between the car's core line and the piece's.
      const [pc, pf] = closest(car.pos, fx, fz, half, { x: f.x, z: f.z }, ax.x, ax.z, fh);
      let nx = pf.x - pc.x;
      let nz = pf.z - pc.z;
      const d = Math.hypot(nx, nz);
      const reach = radius + body.r;
      if (d >= reach) continue;
      if (d < 1e-6) {
        nx = fx;
        nz = fz;
      } else {
        nx /= d;
        nz /= d;
      }
      // Contact point on the car's skin, and its arm from the centre.
      const cx = pc.x + nx * radius;
      const cz = pc.z + nz * radius;
      const rx = cx - car.pos.x;
      const rz = cz - car.pos.z;
      const spin = car.spin ?? 0;
      // Velocity of that point of the car, along the normal.
      const pvx = car.vel.x - spin * rz;
      const pvz = car.vel.z + spin * rx;
      const vn = pvx * nx + pvz * nz;
      if (vn <= 0) {
        // Touching but not closing: just keep the car out.
        car.pos = { x: car.pos.x - nx * (reach - d), z: car.pos.z - nz * (reach - d) };
        continue;
      }
      worst = Math.max(worst, vn);
      if (vn >= body.breakAt && body.how !== "none") {
        // It gives way. The car keeps going, slowed by the momentum it hands over.
        this.down.add(f.id);
        const share = body.mass / (CAR_MASS + body.mass);
        car.vel = { x: car.vel.x - nx * vn * share, z: car.vel.z - nz * vn * share };
        const push = body.how === "fly" ? 1 + share : 1;
        this.hits.push({ id: f.id, kind: f.kind, x: f.x, z: f.z, vx: nx * vn * push + car.vel.x * 0.2, vz: nz * vn * push + car.vel.z * 0.2, how: body.how });
        continue;
      }
      // It holds. Stop the car's point dead against it, with a small rebound and a scrape.
      car.pos = { x: car.pos.x - nx * (reach - d), z: car.pos.z - nz * (reach - d) };
      impulse(car, rx, rz, nx, nz, vn, 0.18, 0.4);
    }
    return worst;
  }
}

/**
 * Apply a contact impulse to one car hitting something that does not move.
 * `vn` is the closing speed of the contact point, `e` the bounce and `mu` the
 * scrape friction along the surface. The car turns about the point it hit.
 */
export function impulse(car: CarState, rx: number, rz: number, nx: number, nz: number, vn: number, e: number, mu: number) {
  const rn = rx * nz - rz * nx;
  const jn = ((1 + e) * vn) / (1 / CAR_MASS + (rn * rn) / CAR_INERTIA);
  let spin = car.spin ?? 0;
  let vx = car.vel.x - (jn / CAR_MASS) * nx;
  let vz = car.vel.z - (jn / CAR_MASS) * nz;
  spin -= (rn * jn) / CAR_INERTIA;
  // Friction along the surface, no more than stops the sliding.
  const tx = -nz;
  const tz = nx;
  const vt = (vx - spin * rz) * tx + (vz + spin * rx) * tz;
  const rt = rx * tz - rz * tx;
  const jtMax = Math.abs(vt) / (1 / CAR_MASS + (rt * rt) / CAR_INERTIA);
  const jt = Math.sign(vt) * Math.min(jtMax, mu * jn);
  vx -= (jt / CAR_MASS) * tx;
  vz -= (jt / CAR_MASS) * tz;
  spin -= (rt * jt) / CAR_INERTIA;
  car.vel = { x: vx, z: vz };
  car.spin = clamp(spin, -6, 6);
}

/** Closest points between segment A (centre a, unit dir, half length ha) and segment B. */
export function closest(a: Vec2, adx: number, adz: number, ha: number, b: Vec2, bdx: number, bdz: number, hb: number): [Vec2, Vec2] {
  const p1 = { x: a.x - adx * ha, z: a.z - adz * ha };
  const q1 = { x: b.x - bdx * hb, z: b.z - bdz * hb };
  const d1 = { x: adx * ha * 2, z: adz * ha * 2 };
  const d2 = { x: bdx * hb * 2, z: bdz * hb * 2 };
  const r = { x: p1.x - q1.x, z: p1.z - q1.z };
  const A = d1.x * d1.x + d1.z * d1.z;
  const E = d2.x * d2.x + d2.z * d2.z;
  const F = d2.x * r.x + d2.z * r.z;
  let s = 0;
  let t = 0;
  if (A < 1e-9 && E < 1e-9) return [a, b];
  if (A < 1e-9) t = clamp(F / E, 0, 1);
  else {
    const C = d1.x * r.x + d1.z * r.z;
    if (E < 1e-9) s = clamp(-C / A, 0, 1);
    else {
      const B = d1.x * d2.x + d1.z * d2.z;
      const den = A * E - B * B;
      s = den > 1e-9 ? clamp((B * F - C * E) / den, 0, 1) : 0;
      t = (B * s + F) / E;
      if (t < 0) {
        t = 0;
        s = clamp(-C / A, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((B - C) / A, 0, 1);
      }
    }
  }
  return [
    { x: p1.x + d1.x * s, z: p1.z + d1.z * s },
    { x: q1.x + d2.x * t, z: q1.z + d2.z * t },
  ];
}

/**
 * Crash two cars of the same mass at contact point (cx, cz), with n the unit
 * normal from A towards B. Returns the closing speed at that point (0 if they
 * were already parting). Both cars change speed and spin.
 */
export function carImpulse(A: CarState, B: CarState, cx: number, cz: number, nx: number, nz: number, e = 0.15, mu = 0.3): number {
  const ax = cx - A.pos.x;
  const az = cz - A.pos.z;
  const bx = cx - B.pos.x;
  const bz = cz - B.pos.z;
  let wa = A.spin ?? 0;
  let wb = B.spin ?? 0;
  const rvx = A.vel.x - wa * az - (B.vel.x - wb * bz);
  const rvz = A.vel.z + wa * ax - (B.vel.z + wb * bx);
  const rel = rvx * nx + rvz * nz;
  if (rel <= 0) return 0;
  const ra = ax * nz - az * nx;
  const rb = bx * nz - bz * nx;
  const jn = ((1 + e) * rel) / (2 / CAR_MASS + (ra * ra + rb * rb) / CAR_INERTIA);
  let avx = A.vel.x - (jn / CAR_MASS) * nx;
  let avz = A.vel.z - (jn / CAR_MASS) * nz;
  let bvx = B.vel.x + (jn / CAR_MASS) * nx;
  let bvz = B.vel.z + (jn / CAR_MASS) * nz;
  wa -= (ra * jn) / CAR_INERTIA;
  wb += (rb * jn) / CAR_INERTIA;
  // Scrape: friction along the contact, up to the sliding speed there.
  const tx = -nz;
  const tz = nx;
  const vt = (avx - wa * az - (bvx - wb * bz)) * tx + (avz + wa * ax - (bvz + wb * bx)) * tz;
  const ta = ax * tz - az * tx;
  const tb = bx * tz - bz * tx;
  const jtMax = Math.abs(vt) / (2 / CAR_MASS + (ta * ta + tb * tb) / CAR_INERTIA);
  const jt = Math.sign(vt) * Math.min(jtMax, mu * jn);
  avx -= (jt / CAR_MASS) * tx;
  avz -= (jt / CAR_MASS) * tz;
  bvx += (jt / CAR_MASS) * tx;
  bvz += (jt / CAR_MASS) * tz;
  wa -= (ta * jt) / CAR_INERTIA;
  wb += (tb * jt) / CAR_INERTIA;
  A.vel = { x: avx, z: avz };
  B.vel = { x: bvx, z: bvz };
  A.spin = clamp(wa, -6, 6);
  B.spin = clamp(wb, -6, 6);
  return rel;
}
