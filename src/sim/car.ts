import { type City, SKY_SLAB, onIce, skySlope, skySurface, skywayAt } from "../city/city";
import { Rect, Vec2, clamp, dirOf, dot } from "../core/math";
import { impulse } from "./street";
import { gridToWorldVec, worldToGridVec } from "../core/warp";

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
  /** Grip on black ice as a share of grip on snow (ice tyres raise it). */
  iceGrip?: number;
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
  /** Height above the road and climb rate, for jumps. Zero on the ground. */
  y?: number;
  vy?: number;
  /** Nose up (+) or down, in radians: from a ramp under the wheels or the climb in a jump. */
  pitch?: number;
  /** Doors that swing open for a moment: someone getting in or out. */
  doors?: DoorSwing[];
}

/** A door on the driver's side (-1) or the other side (+1), front or rear, open from `at` for `hold` seconds. */
export interface DoorSwing {
  side: -1 | 1;
  rear: boolean;
  at: number;
  hold: number;
}

/** Swing a door open now (game time `at`) and shut it again after `hold` seconds. */
export function openDoor(car: CarState, side: -1 | 1, rear: boolean, at: number, hold: number) {
  car.doors = (car.doors ?? []).filter((d) => at < d.at + d.hold + 0.6);
  car.doors.push({ side, rear, at, hold });
}

/** How open a door is, 0 to 1, at game time `now`. */
export function doorOpen(car: CarState, side: -1 | 1, rear: boolean, now: number): number {
  let best = 0;
  for (const d of car.doors ?? []) {
    if (d.side !== side || d.rear !== rear) continue;
    const t = now - d.at;
    if (t < 0) continue;
    const k = t < 0.25 ? t / 0.25 : t < 0.25 + d.hold ? 1 : 1 - (t - 0.25 - d.hold) / 0.3;
    best = Math.max(best, Math.max(0, Math.min(1, k)));
  }
  return best;
}

const GRAVITY = 24;
/** Grip on black ice, as a share of grip on snow. */
export const ICE_GRIP = 0.18;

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

  // In the air: no grip, no steering, just a ballistic arc until the wheels land.
  let landed = 0;
  if ((car.y ?? 0) > groundUnder(city, car) + 0.02 || (car.vy ?? 0) > 0) {
    car.vy = (car.vy ?? 0) - GRAVITY * dt;
    car.y = (car.y ?? 0) + car.vy * dt;
    car.pitch = clamp((car.vy ?? 0) * 0.03, -0.35, 0.35);
    moveBy(car, dt);
    if (car.spin) car.heading += car.spin * dt;
    const g = groundUnder(city, car);
    if (car.y <= g) {
      landed = -car.vy;
      car.y = g;
      car.vy = 0;
    } else {
      // High enough to clear barriers, rocks and parked cars.
      const hit = car.y > 1.6 ? collideWorld(car, spec.radius, city, [], spec.half, 3.5) : collideWorld(car, spec.radius, city, extraObstacles, spec.half);
      return { impact: Math.max(hit, skyWalls(car, spec.radius, city)) };
    }
  }
  // A ramp under the wheels throws the car up, harder the faster it hits it.
  if (city.ramps?.length) {
    for (const r of city.ramps) {
      if (car.pos.x < r.rect.minX || car.pos.x > r.rect.maxX || car.pos.z < r.rect.minZ || car.pos.z > r.rect.maxZ) continue;
      const along = car.vel.x * r.dir.x + car.vel.z * r.dir.z;
      if (along > 9) {
        car.vy = Math.min(13, along * 0.45);
        car.y = 0.05;
      }
      break;
    }
  }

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

  const icy = city.ice?.length ? onIce(city, car.pos) : false;
  const grip = (input.handbrake ? spec.handbrakeGrip : spec.grip) * SNOW_GRIP * (icy ? (spec.iceGrip ?? ICE_GRIP) : 1);
  vl *= Math.exp(-grip * dt);

  // Steering: none at a standstill, full at low speed, a little less when fast, and weak on ice.
  const speedFactor = clamp(Math.abs(vf) / 6, 0, 1) * (1 - 0.35 * clamp(Math.abs(vf) / spec.maxSpeed, 0, 1)) * (icy ? ((spec.iceGrip ?? ICE_GRIP) > ICE_GRIP ? 0.8 : 0.55) : 1);
  const steerBoost = input.handbrake ? 1.5 : 1;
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
  moveBy(car, dt);

  // Follow the road surface: up and down raised-road ramps, off the end into the air.
  const g = groundUnder(city, car);
  const y = car.y ?? 0;
  if (g >= y - 0.5) car.y = g;
  else car.vy = 0; // the road dropped away: fall from here next step
  car.pitch = surfacePitch(city, car);
  const up = (car.y ?? 0) > 1.6;
  const hit = up ? collideWorld(car, spec.radius, city, [], spec.half, 3.5) : collideWorld(car, spec.radius, city, extraObstacles, spec.half);
  return { impact: Math.max(landed > 6 ? landed * 0.8 : 0, hit, skyWalls(car, spec.radius, city)) };
}

/**
 * The height a car at its current height would stand on: a raised road under
 * it when it is on or just below the road surface (so it can drive up a
 * ramp), else the street.
 */
export function groundUnder(city: City, car: CarState): number {
  const at = skywayAt(city, car.pos);
  if (!at) return 0;
  const top = skySurface(at.s, at.t);
  return (car.y ?? 0) >= top - 0.6 ? top : 0;
}

function surfacePitch(city: City, car: CarState): number {
  const at = skywayAt(city, car.pos);
  if (!at || (car.y ?? 0) < 0.05) return 0;
  const along = at.s.ns ? { x: 0, z: 1 } : { x: 1, z: 0 };
  const fg = worldToGridVec(car.pos, dirOf(car.heading));
  const k = (fg.x * along.x + fg.z * along.z) / (Math.hypot(fg.x, fg.z) || 1);
  return Math.atan(skySlope(at.s, at.t) * k);
}

/**
 * Raised roads as solid things: the sides of a ramp are walls to a car beside
 * it, the deck has rails, and a car under the deck passes freely. Works on the
 * grid, like the other collisions. Returns the speed into the wall.
 */
export function skyWalls(car: CarState, radius: number, city: City): number {
  const at = skywayAt(city, car.pos, radius);
  if (!at) return 0;
  const { s, lat } = at;
  const top = skySurface(s, at.t);
  const y = car.y ?? 0;
  const vg = worldToGridVec(car.pos, car.vel);
  const lateral = s.ns ? vg.x : vg.z;
  const setLat = (v: number, vl: number) => {
    if (s.ns) car.pos = { x: s.line + v, z: car.pos.z };
    else car.pos = { x: car.pos.x, z: s.line + v };
    car.vel = gridToWorldVec(car.pos, s.ns ? { x: vl, z: vg.z } : { x: vg.x, z: vl });
  };
  const onTop = Math.abs(lat) <= s.w / 2 && y >= top - 0.6;
  if (onTop) {
    // Rails along both edges, where the road is off the ground.
    const edge = s.w / 2 - radius;
    if (top > 0.4 && Math.abs(lat) > edge) {
      const out = Math.sign(lat) * lateral;
      setLat(Math.sign(lat) * edge, out > 0 ? -lateral * 0.25 : lateral);
      return Math.max(0, out);
    }
    return 0;
  }
  // Beside or under it. Under the deck there is head room; a ramp is solid to the ground.
  const bottom = top >= s.h - 0.01 ? s.h - SKY_SLAB : 0;
  if (y + 1.5 <= bottom || top < 0.3) return 0;
  const side = Math.sign(lat) || 1;
  const out = -side * lateral;
  setLat(side * (s.w / 2 + radius), out > 0 ? -lateral * 0.2 : lateral);
  return Math.max(0, out);
}

/**
 * Velocity and heading live in the world, where the city bends; position
 * lives on the grid. So a car that drives straight in the world drifts across
 * the grid's streets as they curve, and has to steer to stay on the road.
 */
export function moveBy(car: CarState, dt: number) {
  const vg = worldToGridVec(car.pos, car.vel);
  car.pos = { x: car.pos.x + vg.x * dt, z: car.pos.z + vg.z * dt };
}

/** Collide on the grid: velocity into grid space and back, so walls push the right way. */
export function collideWorld(car: CarState, radius: number, city: City, extra: readonly Rect[], half = 0, minHeight = 0): number {
  car.vel = worldToGridVec(car.pos, car.vel);
  const impact = collide(car, radius, city, extra, half, minHeight);
  car.vel = gridToWorldVec(car.pos, car.vel);
  return impact;
}

/**
 * Push the body out of walls and kill the speed going into them. A car is a
 * capsule (three circles along its length), so its nose and tail touch walls
 * where they really are, and a hit at one end turns the car a little.
 */
export function collide(car: CarState, radius: number, city: City, extra: readonly Rect[], half = 0, minHeight = 0): number {
  let impact = 0;
  // Keep only the rects near the whole car once, then test each end against them.
  const reach = radius + half;
  const near: Rect[] = [];
  const keep = (r: Rect) => {
    if (car.pos.x < r.minX - reach || car.pos.x > r.maxX + reach) return;
    if (car.pos.z < r.minZ - reach || car.pos.z > r.maxZ + reach) return;
    near.push(r);
  };
  for (const b of city.buildings) if (b.height >= minHeight) keep(b.rect);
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
