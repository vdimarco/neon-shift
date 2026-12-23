import { City, Node, nodePos } from "../city/city";
import { Rect, Vec2, clamp, dist, wrapAngle } from "../core/math";
import { Rng } from "../core/rng";
import { CarInput, CarSpec, CarState, POLICE_CAR, newCar, stepCar } from "./car";

/** City drivers: slower than the police, and they keep to the right. */
export const TRAFFIC_CAR: CarSpec = { ...POLICE_CAR, maxSpeed: 17, accel: 8 };

const LANE = 3.4;
const CRUISE = 11;
const TURN_SPEED = 6;

export type TrafficKind = "sedan" | "taxi" | "van" | "plow";

export interface TrafficCar {
  id: number;
  car: CarState;
  kind: TrafficKind;
  color: number;
  from: Node;
  to: Node;
  /** Seconds left of coasting after a hard knock. */
  stunned: number;
  /** True while the car waits for something in front of it. */
  braking: boolean;
}

const COLORS = [0x8a1f2b, 0x2b3f6b, 0xd9d9d9, 0x1d1f24, 0x4d5a3a, 0x6b4a2b, 0xa7a9ad, 0x2f6f73, 0x5b2a6b];

/** Unit vector from node a to node b. */
function edgeDir(city: City, a: Node, b: Node): Vec2 {
  const pa = nodePos(city, a);
  const pb = nodePos(city, b);
  const d = Math.max(1e-6, dist(pa, pb));
  return { x: (pb.x - pa.x) / d, z: (pb.z - pa.z) / d };
}

/** The right-hand lane point at node `n` when travelling along direction `u`. */
function lanePoint(city: City, n: Node, u: Vec2): Vec2 {
  const p = nodePos(city, n);
  return { x: p.x - u.z * LANE, z: p.z + u.x * LANE };
}

function neighbours(city: City, n: Node): Node[] {
  const out: Node[] = [];
  if (n.i > city.i0) out.push({ i: n.i - 1, j: n.j });
  if (n.i < city.i0 + city.n) out.push({ i: n.i + 1, j: n.j });
  if (n.j > city.j0) out.push({ i: n.i, j: n.j - 1 });
  if (n.j < city.j0 + city.n) out.push({ i: n.i, j: n.j + 1 });
  return out;
}

const key = (n: Node) => `${n.i},${n.j}`;
const same = (a: Node, b: Node) => a.i === b.i && a.j === b.j;

/**
 * Ambient city traffic. Each car drives node to node in its right-hand lane,
 * picks a random turn at each crossing and brakes for anything in front.
 * The cars are real bodies: the player can hit them and push them around.
 */
export class Traffic {
  cars: TrafficCar[] = [];
  private rng: Rng;

  constructor(private city: City, seed: number, count: number, avoid: Vec2) {
    this.rng = new Rng(seed >>> 0);
    let id = 1;
    let guard = 0;
    while (this.cars.length < count && guard++ < count * 20) {
      const from = { i: city.i0 + this.rng.int(0, city.n), j: city.j0 + this.rng.int(0, city.n) };
      const opts = neighbours(city, from);
      const to = opts[this.rng.int(0, opts.length - 1)];
      const u = edgeDir(city, from, to);
      const a = lanePoint(city, from, u);
      const b = lanePoint(city, to, u);
      const t = this.rng.range(0.2, 0.8);
      const pos = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      if (dist(pos, avoid) < 40) continue;
      if (this.cars.some((c) => dist(c.car.pos, pos) < 12)) continue;
      const car = newCar(pos, Math.atan2(u.z, u.x));
      car.vel = { x: u.x * CRUISE * 0.6, z: u.z * CRUISE * 0.6 };
      const roll = this.rng.next();
      const kind: TrafficKind = roll < 0.18 ? "taxi" : roll < 0.3 ? "van" : roll < 0.35 ? "plow" : "sedan";
      const color = kind === "taxi" ? 0xf2b705 : kind === "plow" ? 0xe86a10 : COLORS[this.rng.int(0, COLORS.length - 1)];
      this.cars.push({ id: id++, car, kind, color, from, to, stunned: 0, braking: false });
    }
  }

  /** Move every car one step. `others` are the cars that traffic must not drive into. */
  step(dt: number, others: readonly CarState[], obstacles: readonly Rect[], closed: ReadonlySet<string>) {
    const everyone = [...others, ...this.cars.map((c) => c.car)];
    for (const t of this.cars) {
      const input = t.stunned > 0 ? this.coast(t, dt) : this.drive(t, everyone, closed);
      stepCar(t.car, input, TRAFFIC_CAR, dt, this.city, obstacles);
    }
  }

  /**
   * Cars left far behind when the city window moves are put back on streets
   * near the player, out of the way, so the streets around them stay busy.
   */
  recycle(player: Vec2) {
    const step = this.city.blockSize + this.city.roadWidth;
    for (const t of this.cars) {
      if (dist(t.car.pos, player) < step * 4.5) continue;
      for (let tries = 0; tries < 20; tries++) {
        const from = { i: this.city.i0 + this.rng.int(0, this.city.n), j: this.city.j0 + this.rng.int(0, this.city.n) };
        const a = nodePos(this.city, from);
        const d = dist(a, player);
        if (d < step * 2 || d > step * 4) continue;
        const opts = neighbours(this.city, from);
        const to = opts[this.rng.int(0, opts.length - 1)];
        const u = edgeDir(this.city, from, to);
        const pos = lanePoint(this.city, from, u);
        if (this.cars.some((c) => c !== t && dist(c.car.pos, pos) < 12)) continue;
        t.car = newCar(pos, Math.atan2(u.z, u.x));
        t.car.vel = { x: u.x * CRUISE * 0.6, z: u.z * CRUISE * 0.6 };
        t.from = from;
        t.to = to;
        t.stunned = 0;
        break;
      }
    }
  }

  /** A knocked car slides for a moment, then rejoins the nearest lane. */
  knock(t: TrafficCar) {
    t.stunned = 2.5;
  }

  private coast(t: TrafficCar, dt: number): CarInput {
    t.stunned -= dt;
    if (t.stunned <= 0) this.rejoin(t);
    return { throttle: -0.4, steer: 0, handbrake: false };
  }

  private rejoin(t: TrafficCar) {
    const step = this.city.blockSize + this.city.roadWidth;
    const o = this.city.roadWidth / 2;
    const i = clamp(Math.round((t.car.pos.x - o) / step), this.city.i0, this.city.i0 + this.city.n);
    const j = clamp(Math.round((t.car.pos.z - o) / step), this.city.j0, this.city.j0 + this.city.n);
    const from = { i, j };
    // Head to the neighbour that the car already points at.
    const f = { x: Math.cos(t.car.heading), z: Math.sin(t.car.heading) };
    let best = neighbours(this.city, from)[0];
    let bestDot = -Infinity;
    for (const nb of neighbours(this.city, from)) {
      const u = edgeDir(this.city, from, nb);
      const d = u.x * f.x + u.z * f.z;
      if (d > bestDot) {
        bestDot = d;
        best = nb;
      }
    }
    // The nearest crossing may still be ahead of the car. Then the car is on
    // the street leading into it, not the one leaving it: drive towards it,
    // so a roadblock there counts as one ahead.
    const u = edgeDir(this.city, from, best);
    const p = nodePos(this.city, from);
    const behind = { i: from.i - (best.i - from.i), j: from.j - (best.j - from.j) };
    const ahead = (t.car.pos.x - p.x) * u.x + (t.car.pos.z - p.z) * u.z;
    if (ahead < 0 && neighbours(this.city, from).some((nb) => same(nb, behind))) {
      t.from = behind;
      t.to = from;
      return;
    }
    t.from = from;
    t.to = best;
  }

  private nextNode(t: TrafficCar, closed: ReadonlySet<string>): Node {
    const opts = neighbours(this.city, t.to).filter((n) => !same(n, t.from) && !closed.has(key(n)));
    if (!opts.length) return t.from;
    // Mostly go straight, sometimes turn.
    const u = edgeDir(this.city, t.from, t.to);
    const straight = opts.find((n) => {
      const v = edgeDir(this.city, t.to, n);
      return v.x * u.x + v.z * u.z > 0.9;
    });
    if (straight && this.rng.chance(0.55)) return straight;
    return opts[this.rng.int(0, opts.length - 1)];
  }

  private drive(t: TrafficCar, everyone: readonly CarState[], closed: ReadonlySet<string>): CarInput {
    const c = t.car;
    let u = edgeDir(this.city, t.from, t.to);
    let end = lanePoint(this.city, t.to, u);
    let toEnd = (end.x - c.pos.x) * u.x + (end.z - c.pos.z) * u.z;

    // Roadblocks at both ends: there is no way out, so turning round would
    // only flip the car back and forth. Pull up short of the barrier ahead
    // and wait there until one of them lifts.
    const boxedIn = closed.has(key(t.to)) && closed.has(key(t.from));
    const waitAt = this.city.roadWidth / 2 + 6;

    // Roadblock ahead: turn round at once.
    if (closed.has(key(t.to)) && !boxedIn) {
      [t.from, t.to] = [t.to, t.from];
      u = edgeDir(this.city, t.from, t.to);
      end = lanePoint(this.city, t.to, u);
      toEnd = (end.x - c.pos.x) * u.x + (end.z - c.pos.z) * u.z;
    }

    let target: Vec2;
    let want = CRUISE;
    if (boxedIn) {
      const start = lanePoint(this.city, t.from, u);
      const along = (c.pos.x - start.x) * u.x + (c.pos.z - start.z) * u.z;
      target = { x: start.x + u.x * (along + 9), z: start.z + u.z * (along + 9) };
      want = toEnd <= waitAt ? 0 : Math.min(CRUISE, Math.max(TURN_SPEED, toEnd - waitAt));
    } else if (toEnd < 4) {
      const next = this.nextNode(t, closed);
      t.from = t.to;
      t.to = next;
      u = edgeDir(this.city, t.from, t.to);
      const start = lanePoint(this.city, t.from, u);
      target = { x: start.x + u.x * 8, z: start.z + u.z * 8 };
      want = TURN_SPEED;
    } else {
      // Pure pursuit on the lane line, a few metres ahead.
      const start = lanePoint(this.city, t.from, u);
      const along = (c.pos.x - start.x) * u.x + (c.pos.z - start.z) * u.z;
      const look = Math.min(along + 9, along + toEnd);
      target = { x: start.x + u.x * look, z: start.z + u.z * look };
      if (toEnd < 16) want = TURN_SPEED + (CRUISE - TURN_SPEED) * ((toEnd - 4) / 12);
    }

    // Brake for any car in front of us.
    const f = { x: Math.cos(c.heading), z: Math.sin(c.heading) };
    t.braking = false;
    for (const o of everyone) {
      if (o === c) continue;
      const dx = o.pos.x - c.pos.x;
      const dz = o.pos.z - c.pos.z;
      const ahead = dx * f.x + dz * f.z;
      if (ahead <= 0 || ahead > 11) continue;
      const side = Math.abs(dx * -f.z + dz * f.x);
      if (side < 2.6) {
        want = ahead < 5.5 ? 0 : Math.min(want, 3);
        t.braking = true;
      }
    }
    // Waiting at the barrier counts as waiting for something in front.
    if (boxedIn && toEnd <= waitAt) t.braking = true;

    const ang = Math.atan2(target.z - c.pos.z, target.x - c.pos.x);
    const steer = clamp(wrapAngle(ang - c.heading) * 2.4, -1, 1);
    const speed = c.vel.x * f.x + c.vel.z * f.z;
    const throttle = speed < want - 0.5 ? 0.7 : speed > want + 0.5 ? -0.8 : 0;
    return { throttle, steer, handbrake: false };
  }
}
