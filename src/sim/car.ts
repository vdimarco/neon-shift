import { City, inBounds } from "../city/city";
import { Rect, Vec2, clamp, dirOf, dot } from "../core/math";

export interface CarSpec {
  maxSpeed: number;
  reverseSpeed: number;
  accel: number;
  brake: number;
  steerRate: number;
  /** How fast sideways slide dies out, per second. Higher grips harder. */
  grip: number;
  handbrakeGrip: number;
  radius: number;
}

export const PLAYER_CAR: CarSpec = {
  maxSpeed: 34,
  reverseSpeed: 10,
  accel: 17,
  brake: 32,
  steerRate: 2.6,
  grip: 7,
  handbrakeGrip: 1.2,
  radius: 1.7,
};

export const POLICE_CAR: CarSpec = { ...PLAYER_CAR, maxSpeed: 31, accel: 15 };

export interface CarState {
  pos: Vec2;
  vel: Vec2;
  heading: number;
  /** 0 to 100. A car at 100 is wrecked. */
  damage: number;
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
  car.heading += clamp(input.steer, -1, 1) * spec.steerRate * speedFactor * steerBoost * Math.sign(vf || 1) * dt;

  // Velocity stays in the old frame. The nose turns first and the tyres
  // pull the car round over the next steps, which is what makes it slide.
  car.vel = { x: f.x * vf + l.x * vl, z: f.z * vf + l.z * vl };
  car.pos = { x: car.pos.x + car.vel.x * dt, z: car.pos.z + car.vel.z * dt };

  return { impact: collide(car, spec.radius, city, extraObstacles) };
}

/** Push the car out of walls and kill the speed going into them. */
export function collide(car: CarState, radius: number, city: City, extra: readonly Rect[]): number {
  let impact = 0;
  const rects: Rect[] = [];
  for (const b of city.buildings) rects.push(b.rect);
  for (const r of extra) rects.push(r);
  for (const r of rects) {
    if (car.pos.x < r.minX - radius || car.pos.x > r.maxX + radius) continue;
    if (car.pos.z < r.minZ - radius || car.pos.z > r.maxZ + radius) continue;
    const cx = clamp(car.pos.x, r.minX, r.maxX);
    const cz = clamp(car.pos.z, r.minZ, r.maxZ);
    let nx = car.pos.x - cx;
    let nz = car.pos.z - cz;
    let d = Math.hypot(nx, nz);
    if (d >= radius) continue;
    if (d < 1e-6) {
      // Centre is inside the rect: push out the shortest way.
      const pushes = [
        { nx: -1, nz: 0, depth: car.pos.x - r.minX },
        { nx: 1, nz: 0, depth: r.maxX - car.pos.x },
        { nx: 0, nz: -1, depth: car.pos.z - r.minZ },
        { nx: 0, nz: 1, depth: r.maxZ - car.pos.z },
      ].sort((a, b) => a.depth - b.depth);
      nx = pushes[0].nx;
      nz = pushes[0].nz;
      car.pos = { x: car.pos.x + nx * (pushes[0].depth + radius), z: car.pos.z + nz * (pushes[0].depth + radius) };
    } else {
      nx /= d;
      nz /= d;
      car.pos = { x: car.pos.x + nx * (radius - d), z: car.pos.z + nz * (radius - d) };
    }
    const into = car.vel.x * nx + car.vel.z * nz;
    if (into < 0) {
      impact = Math.max(impact, -into);
      // Remove the speed into the wall and scrape a little off the rest.
      car.vel = { x: (car.vel.x - into * nx) * 0.85, z: (car.vel.z - into * nz) * 0.85 };
    }
  }
  // City edge: the lake to the south and fences elsewhere.
  if (!inBounds(city, car.pos)) {
    const x = clamp(car.pos.x, 0, city.size);
    const z = clamp(car.pos.z, 0, city.size);
    impact = Math.max(impact, Math.hypot(car.vel.x, car.vel.z) * 0.5);
    car.pos = { x, z };
    car.vel = { x: car.vel.x * -0.3, z: car.vel.z * -0.3 };
  }
  if (impact > 8) car.damage = Math.min(100, car.damage + (impact - 8) * 1.6);
  return impact;
}
