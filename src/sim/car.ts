import { type City, buildingsOutsideWindow } from "../city/city";
import { Rect, Vec2, clamp, dirOf, dot } from "../core/math";
import { impulse } from "./street";

export interface CarSpec {
  maxSpeed: number;
  reverseSpeed: number;
  accel: number;
  brake: number;
  steerRate: number;
  /** How fast sideways slide dies out, per second. Higher grips harder. */
  grip: number;
  handbrakeGrip: number;
  /** Half the car's width: the body is a capsule this round. */
  radius: number;
  /** Half the distance between the front and rear ends of the capsule's core. */
  half: number;
}

export const PLAYER_CAR: CarSpec = {
  maxSpeed: 34,
  reverseSpeed: 10,
  accel: 17,
  brake: 32,
  steerRate: 2.6,
  grip: 7,
  handbrakeGrip: 1.2,
  radius: 1.0,
  half: 1.35,
};

export const POLICE_CAR: CarSpec = { ...PLAYER_CAR, maxSpeed: 31, accel: 15 };

export interface CarState {
  pos: Vec2;
  vel: Vec2;
  heading: number;
  /** 0 to 100. A car at 100 is wrecked. */
  damage: number;
  /** Turn rate a crash gave the car, rad/s. The tyres scrub it off. */
  spin?: number;
}

export interface CarInput {
  throttle: number; // -1..1
  steer: number; // -1..1, positive turns toward +heading
  handbrake: boolean;
}

export const NO_INPUT: CarInput = { throttle: 0, steer: 0, handbrake: false };

export function newCar(pos: Vec2, heading: number): CarState {
  return { pos: { ...pos }, vel: { x: 0, z: 0 }, heading, damage: 0 };
}

export const forwardSpeed = (car: CarState): number => dot(car.vel, dirOf(car.heading));

/** Surface grip. Snow cuts grip, so cars slide more at night. */
export const SNOW_GRIP = 0.75;

export interface StepResult {
  /** Speed into a wall or another car at impact, 0 when nothing was hit. */
  impact: number;
}

/**
 * Move a car one time step with arcade handling: throttle along the nose,
 * slide that dies out by grip, and steering that scales with speed.
 */
export function stepCar(
  car: CarState,
  input: CarInput,
  spec: CarSpec,
  dt: number,
  city: City,
  extraObstacles: readonly Rect[] = [],
): StepResult {
  const f = dirOf(car.heading);
  const l = dirOf(car.heading + Math.PI / 2);
  let vf = dot(car.vel, f);
  let vl = dot(car.vel, l);

  const throttle = clamp(input.throttle, -1, 1);
  if (throttle > 0) {
    vf += (vf < 0 ? spec.brake : spec.accel) * throttle * dt;
  } else if (throttle < 0) {
    vf += (vf > 0 ? -spec.brake : -spec.accel * 0.6) * -throttle * dt;
  } else {
    // Rolling resistance.
    vf -= Math.sign(vf) * Math.min(Math.abs(vf), 4 * dt);
  }
  if (input.handbrake) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 9 * dt);
  vf = clamp(vf, -spec.reverseSpeed, spec.maxSpeed);

  const grip = (input.handbrake ? spec.handbrakeGrip : spec.grip) * SNOW_GRIP;
  vl *= Math.exp(-grip * dt);

  // Steering: none at a standstill, full at low speed, a little less when fast.
  const speedFactor = clamp(Math.abs(vf) / 6, 0, 1) * (1 - 0.35 * clamp(Math.abs(vf) / spec.maxSpeed, 0, 1));
  const steerBoost = input.handbrake ? 1.5 : 1;
  const heading0 = car.heading;
  car.heading += clamp(input.steer, -1, 1) * spec.steerRate * speedFactor * steerBoost * Math.sign(vf || 1) * dt;
  // A crash can set the car spinning; the tyres scrub the spin off, faster with grip.
  if (car.spin) {
    car.heading += car.spin * dt;
    car.spin *= Math.exp(-(input.handbrake ? 1.2 : 2.6) * dt);
    if (Math.abs(car.spin) < 0.02) car.spin = 0;
  }

  // Velocity stays in the old frame. The nose turns first and the tyres
  // pull the car round over the next steps, which is what makes it slide.
  car.vel = { x: f.x * vf + l.x * vl, z: f.z * vf + l.z * vl };
  car.pos = { x: car.pos.x + car.vel.x * dt, z: car.pos.z + car.vel.z * dt };

  const impact = collide(car, spec.radius, city, extraObstacles, spec.half);

  // A car wedged between walls cannot be pushed clear of both, so turning
  // there would sink its nose or tail into a wall step by step, and that
  // overlap would come out all at once later as a jump. Keep the old heading
  // when the turn leaves the body deeper in the walls than it was.
  if (car.heading !== heading0 && spec.half > 0) {
    const near = nearRects(car.pos, spec.radius, spec.half, city, extraObstacles);
    if (near.length > 0) {
      const now = overlap(car.pos, car.heading, spec.radius, spec.half, near);
      if (now > 1e-6 && now > overlap(car.pos, heading0, spec.radius, spec.half, near) + 1e-6) car.heading = heading0;
    }
  }
  return { impact };
}

/** The walls near a capsule, picked the same way collide picks them. */
function nearRects(pos: Vec2, radius: number, half: number, city: City, extra: readonly Rect[]): Rect[] {
  const reach = radius + half;
  const near: Rect[] = [];
  const keep = (r: Rect) => {
    if (pos.x < r.minX - reach || pos.x > r.maxX + reach) return;
    if (pos.z < r.minZ - reach || pos.z > r.maxZ + reach) return;
    near.push(r);
  };
  for (const b of city.buildings) keep(b.rect);
  for (const b of buildingsOutsideWindow(city, pos, reach + radius)) keep(b.rect);
  for (const r of extra) keep(r);
  return near;
}

/** How deep the capsule's three circles sit in the walls, summed. */
function overlap(pos: Vec2, heading: number, radius: number, half: number, rects: readonly Rect[]): number {
  const f = dirOf(heading);
  let total = 0;
  for (const off of [half, 0, -half]) {
    const px = pos.x + f.x * off;
    const pz = pos.z + f.z * off;
    for (const r of rects) {
      const d = Math.hypot(px - clamp(px, r.minX, r.maxX), pz - clamp(pz, r.minZ, r.maxZ));
      if (d >= radius) continue;
      const inside = d < 1e-6 ? Math.min(px - r.minX, r.maxX - px, pz - r.minZ, r.maxZ - pz) : 0;
      total += radius - d + inside;
    }
  }
  return total;
}

/**
 * Push the body out of walls and kill the speed going into them. A car is a
 * capsule (three circles along its length), so its nose and tail touch walls
 * where they really are, and a hit at one end turns the car a little.
 */
export function collide(car: CarState, radius: number, city: City, extra: readonly Rect[], half = 0): number {
  let impact = 0;
  // Keep only the rects near the whole car once, then test each end against them.
  const reach = radius + half;
  const near: Rect[] = [];
  const keep = (r: Rect) => {
    if (car.pos.x < r.minX - reach || car.pos.x > r.maxX + reach) return;
    if (car.pos.z < r.minZ - reach || car.pos.z > r.maxZ + reach) return;
    near.push(r);
  };
  for (const b of city.buildings) keep(b.rect);
  for (const b of buildingsOutsideWindow(city, car.pos, reach + radius)) keep(b.rect);
  for (const r of extra) keep(r);
  if (near.length === 0) return 0;
  const offsets = half > 0 ? [half, 0, -half] : [0];
  for (const off of offsets) {
    for (const r of near) {
      const f = dirOf(car.heading);
      const px = car.pos.x + f.x * off;
      const pz = car.pos.z + f.z * off;
      if (px < r.minX - radius || px > r.maxX + radius) continue;
      if (pz < r.minZ - radius || pz > r.maxZ + radius) continue;
      const cx = clamp(px, r.minX, r.maxX);
      const cz = clamp(pz, r.minZ, r.maxZ);
      let nx = px - cx;
      let nz = pz - cz;
      const d = Math.hypot(nx, nz);
      if (d >= radius) continue;
      let depth: number;
      if (d < 1e-6) {
        // Inside the rect: push out the shortest way.
        const pushes = [
          { nx: -1, nz: 0, depth: px - r.minX },
          { nx: 1, nz: 0, depth: r.maxX - px },
          { nx: 0, nz: -1, depth: pz - r.minZ },
          { nx: 0, nz: 1, depth: r.maxZ - pz },
        ].sort((a, b) => a.depth - b.depth);
        nx = pushes[0].nx;
        nz = pushes[0].nz;
        depth = pushes[0].depth + radius;
      } else {
        nx /= d;
        nz /= d;
        depth = radius - d;
      }
      car.pos = { x: car.pos.x + nx * depth, z: car.pos.z + nz * depth };
      // The point of the car's skin that touched, and how fast it went into the wall.
      const rx = px - nx * radius - car.pos.x;
      const rz = pz - nz * radius - car.pos.z;
      const spin = car.spin ?? 0;
      const into = (car.vel.x - spin * rz) * nx + (car.vel.z + spin * rx) * nz;
      if (into < 0) {
        impact = Math.max(impact, -into);
        // A real hit: the car stops at that point, bounces a little, scrapes along
        // the wall, and swings about the corner that struck.
        impulse(car, rx, rz, -nx, -nz, -into, 0.12, 0.35);
      }
    }
  }
  if (impact > 8) car.damage = Math.min(100, car.damage + (impact - 8) * 1.6);
  return impact;
}
