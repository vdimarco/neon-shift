import {
  City,
  JobSite,
  crossStreets,
  inAlley,
  jobsForNight,
  moveWindow,
  lineOfSight,
  nearestNode,
  nodePos,
  roadCenter,
} from "../city/city";
import { Rect, Vec2, angleTo, clamp, dist, len } from "../core/math";
import { Rng } from "../core/rng";
import { gridHeading, worldHeading } from "../core/warp";
import { type BonusId, type Grade, type RunStats, type Upgrades, armourFactor, bonusCash, bonusFor, gradeRun, metBonus, scannerFactor, upgradedSpec } from "./progress";
import { CarInput, CarSpec, CarState, NO_INPUT, PLAYER_CAR, POLICE_CAR, collide, collideWorld, forwardSpeed, moveBy, newCar, openDoor, skyWalls, stepCar } from "./car";
import {
  DispatchDecision,
  DispatchMove,
  DispatchView,
  Dispatcher,
  MOVE_COST,
  ScriptedDispatcher,
  maxUnits,
  tacticsForNight,
} from "./dispatcher";
import { Driver } from "./driver";
import { Street, StreetHit, carImpulse } from "./street";
import { Traffic, TrafficCar, TrafficKind } from "./traffic";

export type Phase = "briefing" | "drive" | "robbing" | "escape" | "safe" | "busted" | "wrecked" | "campaignOver";

export const NIGHTS = 10;
export const SIGHT_RANGE = 70;
export const HELI_SIGHT = 34;
export const ROB_RADIUS = 8;
export const SAFE_RADIUS = 9;
/** Ordinary cars on the streets each night. */
export const TRAFFIC_COUNT = 24;

export type UnitMode = "respond" | "pursue" | "search" | "leave";

export interface PoliceUnit {
  id: number;
  car: CarState;
  driver: Driver;
  mode: UnitMode;
  searchCenter: Vec2 | null;
  searchRadius: number;
  leaveTimer: number;
}

export interface Roadblock {
  node: { i: number; j: number };
  rect: Rect;
  expires: number;
}

export interface Heli {
  pos: Vec2;
  until: number;
}

export type GameEvent =
  | { type: "radio"; text: string; source: string }
  | { type: "message"; text: string }
  | { type: "heat"; level: number }
  | { type: "crash"; speed: number }
  | { type: "street"; hit: StreetHit; player: boolean }
  | { type: "phase"; phase: Phase };

export interface PlayerInput extends CarInput {
  swap: boolean;
  /** Get out of the car, or into the nearest car when on foot. */
  exit?: boolean;
  /** Touch play: the car keeps to the street's bend and slides less. */
  assist?: boolean;
  /** Touch play: the car drives forward by itself when no pedal is held. */
  autoGas?: boolean;
  /** On foot: turn the view by this many radians this step (positive turns right). */
  look?: number;
  /** On foot: a thumb stick relative to the view, x right and y forward, each -1..1. */
  walk?: { x: number; y: number };
}


/**
 * Steering help for touch play. When the thumb is near the middle and the car
 * points roughly along the street, it steers the car along the street's bend
 * and back toward the middle of the road. A firm push on the stick turns as
 * usual, so it never fights a turn into a side street.
 */
export function assistSteer(city: City, car: CarState, steer: number): number {
  const vf = forwardSpeed(car);
  if (vf < 3) return steer;
  const w = 1 - clamp(Math.abs(steer) / 0.35, 0, 1);
  if (w <= 0) return steer;
  const step = city.blockSize + city.roadWidth;
  const rw = city.roadWidth;
  const mod = (a: number) => ((a % step) + step) % step;
  const onNS = mod(car.pos.x) < rw;
  const onEW = mod(car.pos.z) < rw;
  if (!onNS && !onEW) return steer;
  const gh = gridHeading(car.pos, car.heading);
  const g = { x: Math.cos(gh), z: Math.sin(gh) };
  // The street the car points along, and how far it is from that street's middle.
  let dir: Vec2;
  let off: Vec2;
  if (onNS && (!onEW || Math.abs(g.z) >= Math.abs(g.x))) {
    dir = { x: 0, z: Math.sign(g.z) || 1 };
    off = { x: Math.floor(car.pos.x / step) * step + rw / 2 - car.pos.x, z: 0 };
  } else {
    dir = { x: Math.sign(g.x) || 1, z: 0 };
    off = { x: 0, z: Math.floor(car.pos.z / step) * step + rw / 2 - car.pos.z };
  }
  if (g.x * dir.x + g.z * dir.z < Math.cos(0.6)) return steer;
  const pull = 0.5;
  const aim = { x: dir.x * 20 + clamp(off.x, -4, 4) * pull * 2, z: dir.z * 20 + clamp(off.z, -4, 4) * pull * 2 };
  const target = worldHeading(car.pos, aim);
  let err = target - car.heading;
  err = Math.atan2(Math.sin(err), Math.cos(err));
  return steer + clamp(err * 2.4, -1, 1) * w;
}

/** What the player's car looks like: their own car, the swap car, or one taken off the street. */
export type RideLook = "player" | "alt" | TrafficKind;

/** A car left standing in the street, with nobody in it. */
export interface ParkedCar {
  id: number;
  car: CarState;
  look: RideLook;
  color?: number;
}

/** How a person on foot moves, metres a second. */
export const WALK_SPEED = 4.2;
export const SPRINT_SPEED = 7.5;
export const PERSON_RADIUS = 0.45;
/** How close a car must be to get in. */
export const ENTER_RANGE = 5;
/** Fastest you can jump out of a moving car, in m/s (about 32 km/h). */
export const EXIT_SPEED = 9;

/** Walk one step: turn on the spot, move along the nose, stop at walls. */
/**
 * Walk relative to the view: the stick's direction, turned by the view's yaw, is
 * where the person goes, and the body turns to face it.
 */
export function stepWalk(
  body: CarState,
  view: number,
  walk: { x: number; y: number },
  sprint: boolean,
  dt: number,
  city: City,
  extra: readonly Rect[],
): void {
  const mag = Math.min(1, Math.hypot(walk.x, walk.y));
  let want = { x: 0, z: 0 };
  if (mag > 0.08) {
    // Heading grows clockwise on screen, so the stick's right (+x) adds to the angle.
    const dir = view + Math.atan2(walk.x, walk.y);
    const turn = Math.atan2(Math.sin(dir - body.heading), Math.cos(dir - body.heading));
    body.heading += clamp(turn, -12 * dt, 12 * dt);
    const speed = sprint ? SPRINT_SPEED : WALK_SPEED * Math.min(1, mag * 1.25);
    want = { x: Math.cos(dir) * speed, z: Math.sin(dir) * speed };
  }
  const k = Math.min(1, dt * 12);
  body.vel = { x: body.vel.x + (want.x - body.vel.x) * k, z: body.vel.z + (want.z - body.vel.z) * k };
  moveBy(body, dt);
  const before = body.damage;
  collideWorld(body, PERSON_RADIUS, city, extra);
  skyWalls(body, PERSON_RADIUS, city);
  body.damage = before;
}

export interface Campaign {
  night: number;
  bank: number;
  /** Escape intersections from earlier nights, "i,j" to count. */
  habits: Record<string, number>;
  /** Which part of town the habits were learned in; they reset in a new one. */
  habitsStage?: string;
  /** Garage upgrades bought with the bank. */
  upgrades?: Upgrades;
  log: Array<{ night: number; job: string; outcome: Phase; take: number; grade?: Grade; bonus?: boolean; time?: number }>;
}

export const newCampaign = (): Campaign => ({ night: 1, bank: 0, habits: {}, log: [] });

/** Everything about one night's run. Rendering reads it; it never reads rendering. */
export class Game {
  readonly city: City;
  readonly campaign: Campaign;
  readonly rng: Rng;
  dispatcher: Dispatcher;
  readonly fallback: ScriptedDispatcher;

  phase: Phase = "briefing";
  time = 0;
  jobs: JobSite[];
  job: JobSite | null = null;
  /** The body the player moves now: their car, or their person when on foot. */
  player: CarState;
  /** The car the player drives, or last drove. */
  vehicle: CarState;
  ride: { look: RideLook; color?: number } = { look: "player" };
  onFoot = false;
  /** On foot: which way the view looks. The camera follows it, and walking goes relative to it. */
  lookYaw = 0;
  /** Empty cars in the street, the one the player left among them. */
  parked: ParkedCar[] = [];
  private nextParkedId = 1;
  robTimer = 0;
  take = 0;

  heat = 0;
  spotted = false;
  spottedFor = 0;
  unseenFor = 0;
  lastSeen: Vec2 | null = null;
  lastSeenVel: Vec2 | null = null;
  bustTimer = 0;
  /** Seconds that witnesses at the job keep reporting the car. */
  witnessFor = 0;
  swapsLeft = 1;
  swapped = false;
  /** The player's car with garage upgrades on it. */
  readonly spec: CarSpec;
  private readonly assistSpec: CarSpec;
  /** The car the night started in, for the bonus goal that keeps it. */
  private firstCar: CarState;
  /** Tonight's numbers, for the bonus goal and the grade. */
  alarmAt = -1;
  maxHeat = 0;
  crashes = 0;
  private crashCooldown = 0;
  private lastDamage = 0;
  private lastVehicle: CarState | null = null;
  /** Roadblocks the police put on the player's usual escape routes tonight, by street names. */
  habitBlocks: string[] = [];
  /** The result of the night, once it is over. */
  result: { grade: Grade | null; bonus: boolean; bonusCash: number; time: number } | null = null;
  escapeNode: string | null = null;

  units: PoliceUnit[] = [];
  roadblocks: Roadblock[] = [];
  /** Ordinary drivers on the city streets. */
  traffic: Traffic;
  private witnessCooldown = 0;
  /** Cars the player has taken from drivers tonight. */
  stolen = 0;
  heli: Heli | null = null;
  budget = 0;
  private nextUnitId = 1;
  private dispatchTimer = 0;
  private pending = false;
  private bumpCooldown = 0;
  private lastSafeHint = -10;
  events: GameEvent[] = [];
  radioLog: Array<{ t: number; text: string; source: string }> = [];

  constructor(city: City, campaign: Campaign, dispatcher?: Dispatcher) {
    this.city = city;
    this.campaign = campaign;
    this.rng = new Rng((city.seed + campaign.night * 101) >>> 0);
    this.fallback = new ScriptedDispatcher(city.seed + campaign.night);
    this.dispatcher = dispatcher ?? this.fallback;
    // Every night starts at the same corner: put the city window round it first.
    const step = city.blockSize + city.roadWidth;
    const half = Math.floor(city.n / 2);
    moveWindow(city, Math.floor(city.spawn.x / step) - half, Math.floor(city.spawn.z / step) - half);
    this.street = new Street(city);
    this.jobs = jobsForNight(city, campaign.night);
    // Point along the street as the city bend draws it.
    this.player = newCar(city.spawn, worldHeading(city.spawn, { x: 0, z: 1 }));
    this.vehicle = this.player;
    this.firstCar = this.player;
    const ups = campaign.upgrades;
    this.spec = upgradedSpec(PLAYER_CAR, ups);
    this.assistSpec = { ...this.spec, grip: this.spec.grip * 1.35 };
    this.swapsLeft = 1 + (ups?.swap ?? 0);
    this.traffic = new Traffic(city, city.seed * 7 + campaign.night * 13, TRAFFIC_COUNT, city.spawn);
  }

  get night(): number {
    return this.campaign.night;
  }

  get over(): boolean {
    return this.phase === "safe" || this.phase === "busted" || this.phase === "wrecked";
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.events.push({ type: "phase", phase: p });
  }

  private say(text: string) {
    this.events.push({ type: "message", text });
  }

  private radio(text: string, source: string) {
    if (!text) return;
    this.radioLog.push({ t: this.time, text, source });
    if (this.radioLog.length > 30) this.radioLog.shift();
    this.events.push({ type: "radio", text, source });
  }

  selectJob(id: string) {
    if (this.phase !== "briefing") return;
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    this.job = job;
    this.setPhase("drive");
    this.say(`Job: ${job.name}. Drive to the marker.`);
  }

  /** All roadblock rects, for collisions. */
  obstacles(): Rect[] {
    const out = this.roadblocks.map((r) => r.rect);
    for (const w of this.city.works) out.push(w.rect);
    for (const p of this.city.pillars ?? []) out.push(p);
    return out;
  }

  step(dt: number, input: PlayerInput = { ...NO_INPUT, swap: false }) {
    if (this.phase === "briefing" || this.over || this.phase === "campaignOver") return;
    this.time += dt;
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);

    const evStart = this.events.length;
    this.crashCooldown = Math.max(0, this.crashCooldown - dt);
    if (this.lastVehicle !== this.vehicle) {
      this.lastVehicle = this.vehicle;
      this.lastDamage = this.vehicle.damage;
    }
    if (input.exit) this.toggleCar();
    if (this.onFoot) {
      this.lookYaw += input.look ?? 0;
      // Keys and pads without a second stick: left and right turn the view, forward and back walk.
      const walk = input.walk ?? { x: 0, y: input.throttle };
      if (!input.walk) this.lookYaw += clamp(input.steer, -1, 1) * 2.6 * dt;
      stepWalk(this.player, this.lookYaw, walk, input.handbrake, dt, this.city, this.obstacles());
    } else {
      const help = input.assist && !input.handbrake;
      let drive = help ? { ...input, steer: assistSteer(this.city, this.player, input.steer) } : input;
      if (input.autoGas && input.throttle === 0) drive = { ...drive, throttle: this.autoThrottle() };
      const res = stepCar(this.player, drive, help ? this.assistSpec : this.spec, dt, this.city, this.obstacles());
      if (res.impact > 7) this.events.push({ type: "crash", speed: res.impact });
    }
    for (const p of this.parked) stepCar(p.car, { throttle: 0, steer: 0, handbrake: true }, PLAYER_CAR, dt, this.city, this.obstacles());
    this.followPlayer();

    switch (this.phase) {
      case "drive":
        this.stepDrive();
        break;
      case "robbing":
        this.stepRobbing(dt);
        break;
      case "escape":
        this.stepEscape(dt, input);
        break;
    }

    this.stepPolice(dt);
    this.witnessCooldown = Math.max(0, this.witnessCooldown - dt);
    this.traffic.step(
      dt,
      [this.player, ...this.parked.map((p) => p.car), ...this.units.map((u) => u.car)],
      this.obstacles(),
      new Set(this.roadblocks.map((r) => `${r.node.i},${r.node.j}`)),
    );
    this.carCollisions();
    this.streetCollisions();

    // Armour soaks up part of each knock the car takes.
    const v = this.vehicle;
    if (v === this.lastVehicle && v.damage > this.lastDamage) v.damage = this.lastDamage + (v.damage - this.lastDamage) * armourFactor(this.campaign.upgrades);
    this.lastDamage = v.damage;
    for (let k = evStart; k < this.events.length; k++) {
      const e = this.events[k];
      if (e.type === "crash" && e.speed >= 7 && this.crashCooldown === 0) {
        this.crashes += 1;
        this.crashCooldown = 1;
      }
    }
    this.maxHeat = Math.max(this.maxHeat, this.heat);

    if (this.player.damage >= 100 && !this.over) this.end("wrecked");
  }

  /**
   * The crew's walk for the renderer: out of the car into the building at
   * `start`, and back out at a run so they reach the car at `end`.
   */
  crewPlan: { door: Vec2; start: number; end: number } | null = null;
  private crewBack = false;

  /**
   * Gas for touch play when no pedal is held: drive on, but ease off and stop
   * at the job marker, and hold still while the crew is inside.
   */
  private autoThrottle(): number {
    if (this.phase === "robbing") return Math.abs(forwardSpeed(this.player)) > 0.5 ? -1 : 0;
    if (this.phase === "drive" && this.job) {
      const d = dist(this.player.pos, this.job.pos);
      const v = forwardSpeed(this.player);
      if (d < 40) {
        // Aim for a speed that falls to zero at the marker.
        const want = Math.max(0, (d - ROB_RADIUS * 0.5) * 0.45);
        return v > want + 1 ? -1 : v < want - 1 ? 0.5 : 0;
      }
    }
    return 1;
  }

  private stepDrive() {
    if (!this.job) return;
    if (!this.onFoot && dist(this.player.pos, this.job.pos) < ROB_RADIUS && Math.abs(forwardSpeed(this.player)) < 3) {
      this.robTimer = 4.5 + this.job.risk;
      this.setPhase("robbing");
      this.say("Hold still. The crew is going in.");
      // Two of the crew climb out on the kerb side and the back, and head for the door.
      this.crewPlan = { door: this.buildingDoor(this.job.pos), start: this.time, end: this.time + this.robTimer };
      this.crewBack = false;
      openDoor(this.player, 1, false, this.time, 0.8);
      openDoor(this.player, 1, true, this.time + 0.15, 0.8);
    }
  }

  /** The nearest building wall to a spot: where the crew goes in and comes out. */
  private buildingDoor(p: Vec2): Vec2 {
    let best: Vec2 = { x: p.x, z: p.z + 6 };
    let bd = 22;
    for (const b of this.city.buildings) {
      if (b.height < 4) continue;
      const q = { x: clamp(p.x, b.rect.minX, b.rect.maxX), z: clamp(p.z, b.rect.minZ, b.rect.maxZ) };
      const d = dist(p, q);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    return best;
  }

  private stepRobbing(dt: number) {
    if (!this.job) return;
    if (dist(this.player.pos, this.job.pos) > ROB_RADIUS + 2) {
      this.setPhase("drive");
      this.crewPlan = null;
      this.say("You left the crew behind. Go back to the marker.");
      return;
    }
    this.robTimer -= dt;
    // The crew comes running out; the doors open for them just before they reach the car.
    if (!this.crewBack && this.robTimer < 0.8) {
      this.crewBack = true;
      openDoor(this.player, 1, false, this.time, 0.7);
      openDoor(this.player, 1, true, this.time + 0.1, 0.7);
    }
    if (this.robTimer <= 0) {
      this.crewPlan = null;
      this.take = this.job.payout;
      this.heat = this.job.risk;
      this.lastSeen = { ...this.job.pos };
      this.lastSeenVel = { x: 0, z: 0 };
      this.spotted = true;
      this.witnessFor = 4;
      this.unseenFor = 0;
      this.budget = 4 + this.heat * 2;
      this.setPhase("escape");
      this.alarmAt = this.time;
      this.events.push({ type: "heat", level: this.heat });
      this.say(`Alarm tripped. You have $${this.take}. Lose the police and reach a safehouse.`);
      this.radio(`All units, alarm at the ${this.job.name.toLowerCase()}. Suspect vehicle leaving now.`, "dispatch");
      this.dispatchTimer = 0.5;
    }
  }

  private stepEscape(dt: number, input: PlayerInput) {
    // Who can see the player?
    let seen = false;
    for (const u of this.units) {
      if (u.mode === "leave") continue;
      const d = dist(u.car.pos, this.player.pos);
      if (d < SIGHT_RANGE && lineOfSight(this.city, u.car.pos, this.player.pos)) {
        seen = true;
        break;
      }
    }
    if (this.heli && dist(this.heli.pos, this.player.pos) < HELI_SIGHT) seen = true;
    if (this.witnessFor > 0) {
      this.witnessFor -= dt;
      seen = true;
    }
    this.spotted = seen && this.heat > 0;

    if (this.spotted) {
      this.lastSeen = { ...this.player.pos };
      this.lastSeenVel = { ...this.player.vel };
      this.unseenFor = 0;
      this.spottedFor += dt;
      if (this.spottedFor > 25 && this.heat < 5) {
        this.spottedFor = 0;
        this.raiseHeat("They're calling in more cars.");
      }
    } else if (this.heat > 0) {
      this.unseenFor += dt;
      this.spottedFor = Math.max(0, this.spottedFor - dt);
      if (this.unseenFor > (5 + this.heat * 2) * scannerFactor(this.campaign.upgrades)) {
        this.unseenFor = 0;
        this.heat -= 1;
        this.events.push({ type: "heat", level: this.heat });
        if (this.heat === 0) {
          this.escapeNode = this.nodeKey(this.player.pos);
          this.say("You lost them. Get to a safehouse.");
          this.radio("Dispatch, we lost the suspect. Units return to patrol.", "dispatch");
          for (const u of this.units) u.mode = "leave";
          this.heli = null;
        }
      }
    }

    // Busted: a police car is on you and you are not moving.
    const near = this.units.some((u) => u.mode !== "leave" && dist(u.car.pos, this.player.pos) < 5.5 && Math.abs((u.car.y ?? 0) - (this.player.y ?? 0)) < 2);
    // On foot there is no outrunning a car: once one is on you, they get out and grab you.
    if (near && (this.onFoot || Math.abs(forwardSpeed(this.player)) < 3)) this.bustTimer += this.onFoot ? dt * 1.6 : dt;
    else this.bustTimer = Math.max(0, this.bustTimer - dt * 2);
    if (this.bustTimer > 2.5) {
      this.end("busted");
      return;
    }

    // Car swap in an alley.
    if (input.swap && this.swapsLeft > 0) {
      if (this.onFoot) this.say("Get back in a car first.");
      else if (!inAlley(this.city, this.player.pos)) this.say("Swap cars in an alley.");
      else if (this.spotted) this.say("Not while they can see you.");
      else {
        this.swapsLeft -= 1;
        this.swapped = !this.swapped;
        this.ride = { look: this.swapped ? "alt" : "player" };
        this.player.damage = 0;
        if (this.heat > 0) {
          this.heat -= 1;
          this.events.push({ type: "heat", level: this.heat });
        }
        this.lastSeenVel = null;
        this.say("New car. They're looking for the old one.");
      }
    }

    // Safehouse.
    for (const s of this.city.safehouses) {
      if (dist(this.player.pos, s) < SAFE_RADIUS && Math.abs(forwardSpeed(this.player)) < 8) {
        if (this.onFoot) {
          if (this.time - this.lastSafeHint > 4) {
            this.lastSafeHint = this.time;
            this.say("The garage is for cars. Bring one in.");
          }
          continue;
        }
        if (this.heat > 0) {
          if (this.time - this.lastSafeHint > 4) {
            this.lastSafeHint = this.time;
            this.say("The garage stays shut while you have heat. Lose the police first.");
          }
          continue;
        }
        if (!this.escapeNode) this.escapeNode = this.nodeKey(this.player.pos);
        this.end("safe");
        return;
      }
    }

    this.runDispatch(dt);
  }

  /**
   * The city has no edge. When the player gets two blocks off the middle of
   * the window, slide the window so they are back in the middle; traffic far
   * behind is moved to streets around them.
   */
  private followPlayer() {
    const step = this.city.blockSize + this.city.roadWidth;
    const half = Math.floor(this.city.n / 2);
    const bi = Math.floor(this.player.pos.x / step);
    const bj = Math.floor(this.player.pos.z / step);
    const ci = this.city.i0 + half;
    const cj = this.city.j0 + half;
    if (Math.abs(bi - ci) < 2 && Math.abs(bj - cj) < 2) return;
    moveWindow(this.city, bi - half, bj - half);
    this.traffic.recycle(this.player.pos);
    this.parked = this.parked.filter((p) => dist(p.car.pos, this.player.pos) < step * 5);
  }

  private nodeKey(p: Vec2): string {
    const nd = nearestNode(this.city, p);
    return `${nd.i},${nd.j}`;
  }

  private raiseHeat(why: string) {
    if (this.heat >= 5) return;
    this.heat += 1;
    this.events.push({ type: "heat", level: this.heat });
    this.say(why);
  }

  private end(outcome: "safe" | "busted" | "wrecked") {
    // A clean getaway keeps the whole take. A crash or an arrest keeps a quarter.
    let kept = outcome === "safe" ? this.take : Math.floor(this.take / 4 / 50) * 50;
    const stats = this.runStats();
    const bonusId = this.bonusGoal();
    const bonus = outcome === "safe" && !!bonusId && metBonus(bonusId, stats);
    const extra = bonus && this.job ? bonusCash(this.job) : 0;
    kept += extra;
    const grade = outcome === "safe" ? gradeRun(stats, bonus) : null;
    this.result = { grade, bonus, bonusCash: extra, time: stats.escapeTime };
    this.campaign.bank += kept;
    if (this.escapeNode && outcome === "safe") {
      this.campaign.habits[this.escapeNode] = (this.campaign.habits[this.escapeNode] ?? 0) + 1;
    }
    this.campaign.log.push({ night: this.night, job: this.job?.name ?? "", outcome, take: kept, grade: grade ?? undefined, bonus, time: Math.round(stats.escapeTime) });
    this.setPhase(outcome);
    if (outcome === "safe") this.say(`Clean getaway. You banked $${kept}.`);
    if (outcome === "busted") {
      this.say(`Busted. You stashed a quarter before they cuffed you: $${kept} saved.`);
      this.radio("Suspect in custody. Good work, everyone.", "dispatch");
    }
    if (outcome === "wrecked") this.say(`The car is wrecked. You got away on foot with $${kept}.`);
  }

  /** Tonight's bonus goal, from the job picked. */
  bonusGoal(): BonusId | null {
    return this.job ? bonusFor(this.job) : null;
  }

  runStats(): RunStats {
    return {
      escapeTime: this.alarmAt >= 0 ? this.time - this.alarmAt : 0,
      maxHeat: this.maxHeat,
      crashes: this.crashes,
      damage: this.vehicle.damage,
      sameCar: this.vehicle === this.firstCar && !this.swapped,
    };
  }

  /** The player's usual escape routes, by street names, most used first. */
  knownRoutes(max = 2): string[] {
    return Object.entries(this.campaign.habits)
      .sort((a, b) => b[1] - a[1])
      .slice(0, max)
      .map(([k]) => {
        const [i, j] = k.split(",").map(Number);
        return crossStreets(this.city, nodePos(this.city, { i, j }));
      });
  }

  // ---- Dispatcher -------------------------------------------------------

  view(): DispatchView {
    const habits = Object.entries(this.campaign.habits)
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k);
    return {
      time: this.time,
      night: this.night,
      heat: this.heat,
      spotted: this.spotted,
      lastSeen: this.lastSeen,
      lastSeenVel: this.lastSeenVel,
      secondsSinceSeen: this.unseenFor,
      units: this.units
        .filter((u) => u.mode !== "leave")
        .map((u) => ({ id: u.id, pos: { ...u.car.pos }, busy: u.mode === "pursue" })),
      roadblocks: this.roadblocks.length,
      heliActive: !!this.heli,
      budget: this.budget,
      habits,
    };
  }

  private runDispatch(dt: number) {
    if (this.heat <= 0) return;
    this.budget = Math.min(30, this.budget + (0.3 + this.heat * 0.35) * dt);
    this.dispatchTimer -= dt;
    if (this.dispatchTimer > 0 || this.pending) return;
    this.dispatchTimer = 2.5;
    const view = this.view();
    let result: DispatchDecision | Promise<DispatchDecision>;
    try {
      result = this.dispatcher.decide(view, this.city);
    } catch {
      result = this.fallback.decide(view, this.city);
    }
    if (result instanceof Promise) {
      this.pending = true;
      const name = this.dispatcher.name;
      const within = this.dispatcher.answerWithinMs ?? 1500;
      const late = Math.max(within, this.dispatcher.lateAnswerMs ?? within);
      // If the answer is slow, a scripted move covers this turn. A late answer still counts.
      let covered = false;
      const coverScripted = () => {
        if (covered) return;
        covered = true;
        this.applyDecision(this.fallback.decide(this.view(), this.city), this.fallback.name);
      };
      const cover = setTimeout(coverScripted, within);
      let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<null>((r) => (giveUpTimer = setTimeout(() => r(null), late)));
      Promise.race([result, giveUp])
        .then((d) => (d ? this.applyDecision(d, name) : coverScripted()))
        .catch(coverScripted)
        .finally(() => {
          clearTimeout(cover);
          clearTimeout(giveUpTimer);
          this.pending = false;
        });
    } else {
      this.applyDecision(result, this.dispatcher.name);
    }
  }

  applyDecision(d: DispatchDecision, source: string) {
    if (this.phase !== "escape" || this.heat <= 0) return;
    const m = d.move;
    if (!tacticsForNight(this.night).has(m.kind)) return;
    const cost = MOVE_COST[m.kind];
    if (cost > this.budget) return;
    if (!this.applyMove(m)) return;
    this.budget -= cost;
    this.radio(d.line, source);
  }

  private applyMove(m: DispatchMove): boolean {
    switch (m.kind) {
      case "hold":
        return true;
      case "send": {
        let unit = m.unitId !== null ? this.units.find((u) => u.id === m.unitId) : undefined;
        if (!unit) {
          if (this.units.filter((u) => u.mode !== "leave").length >= maxUnits(this.heat)) return false;
          unit = this.spawnUnit(m.to);
        }
        unit.mode = this.spotted ? "pursue" : "respond";
        unit.driver.setGoal(m.to);
        return true;
      }
      case "roadblock": {
        const key = `${m.node.i},${m.node.j}`;
        if (this.roadblocks.some((r) => `${r.node.i},${r.node.j}` === key)) return false;
        const c = nodePos(this.city, m.node);
        if (dist(c, this.player.pos) < 25) return false;
        const h = this.city.roadWidth / 2 - 0.5;
        this.roadblocks.push({ node: m.node, rect: { minX: c.x - h, maxX: c.x + h, minZ: c.z - h, maxZ: c.z + h }, expires: this.time + 45 });
        // A block on a route the player used before: tell them the police remembered.
        if ((this.campaign.habits[key] ?? 0) > 0) {
          const where = crossStreets(this.city, c);
          if (!this.habitBlocks.includes(where)) this.habitBlocks.push(where);
          this.say(`Roadblock at ${where}. They remember you got away there.`);
        }
        return true;
      }
      case "heli": {
        if (this.heli) return false;
        const from = this.lastSeen ?? this.player.pos;
        this.heli = { pos: { x: from.x, z: from.z - 150 }, until: this.time + 40 };
        return true;
      }
      case "search": {
        const free = this.units.filter((u) => u.mode !== "leave" && u.mode !== "pursue");
        const pool = free.length ? free : this.units.filter((u) => u.mode !== "leave");
        if (!pool.length) {
          if (this.units.length >= maxUnits(this.heat)) return false;
          pool.push(this.spawnUnit(m.center));
        }
        for (const u of pool) {
          u.mode = "search";
          u.searchCenter = m.center;
          u.searchRadius = m.radius;
          u.driver.setGoal(this.randomNear(m.center, m.radius));
        }
        return true;
      }
    }
  }

  private spawnUnit(toward: Vec2): PoliceUnit {
    // Spawn on a road node out of the player's sight, not too far away.
    let best: Vec2 | null = null;
    let bestD = Infinity;
    for (let i = this.city.i0; i <= this.city.i0 + this.city.n; i++) {
      for (let j = this.city.j0; j <= this.city.j0 + this.city.n; j++) {
        const p = nodePos(this.city, { i, j });
        const d = dist(p, this.player.pos);
        if (d < 110) continue;
        if (d < SIGHT_RANGE * 1.4 && lineOfSight(this.city, p, this.player.pos)) continue;
        const score = d + this.rng.range(0, 60);
        if (score < bestD) {
          bestD = score;
          best = p;
        }
      }
    }
    const pos = best ?? { x: roadCenter(this.city, this.city.i0), z: roadCenter(this.city, this.city.j0) };
    const car = newCar(pos, angleTo(pos, toward));
    const driver = new Driver();
    driver.cruise = 28 + this.heat;
    const unit: PoliceUnit = { id: this.nextUnitId++, car, driver, mode: "respond", searchCenter: null, searchRadius: 0, leaveTimer: 0 };
    this.units.push(unit);
    return unit;
  }

  private randomNear(c: Vec2, r: number): Vec2 {
    const a = this.rng.range(0, Math.PI * 2);
    const d = this.rng.range(0, r);
    const p = { x: c.x + Math.cos(a) * d, z: c.z + Math.sin(a) * d };
    const nd = nearestNode(this.city, p);
    return nodePos(this.city, nd);
  }

  // ---- Police movement -----------------------------------------------

  private stepPolice(dt: number) {
    this.roadblocks = this.roadblocks.filter((r) => r.expires > this.time);
    const closed = new Set(this.roadblocks.map((r) => `${r.node.i},${r.node.j}`));

    if (this.heli) {
      if (this.time > this.heli.until) {
        this.heli = null;
        this.radio("Air One, low on fuel. Returning to base.", "dispatch");
      } else {
        const target = this.spotted ? this.player.pos : (this.lastSeen ?? this.player.pos);
        const d = dist(this.heli.pos, target);
        const speed = 27;
        if (d > 1) {
          const k = Math.min(1, (speed * dt) / d);
          this.heli.pos = { x: this.heli.pos.x + (target.x - this.heli.pos.x) * k, z: this.heli.pos.z + (target.z - this.heli.pos.z) * k };
        }
      }
    }

    for (const u of this.units) {
      switch (u.mode) {
        case "pursue":
          if (this.spotted) u.driver.setGoalIfFar(this.player.pos, 6);
          else if (this.lastSeen) {
            u.driver.setGoalIfFar(this.lastSeen, 6);
            if (dist(u.car.pos, this.lastSeen) < 12) {
              u.mode = "search";
              u.searchCenter = this.lastSeen;
              u.searchRadius = 70;
            }
          }
          break;
        case "respond":
          if (this.spotted && dist(u.car.pos, this.player.pos) < SIGHT_RANGE) u.mode = "pursue";
          else if (u.driver.goal && dist(u.car.pos, u.driver.goal) < 10) {
            u.mode = "search";
            u.searchCenter = u.driver.goal;
            u.searchRadius = 70;
          }
          break;
        case "search":
          if (this.spotted && dist(u.car.pos, this.player.pos) < SIGHT_RANGE) u.mode = "pursue";
          else if (!u.driver.goal || dist(u.car.pos, u.driver.goal) < 10) {
            u.driver.setGoal(this.randomNear(u.searchCenter ?? u.car.pos, u.searchRadius || 70));
          }
          break;
        case "leave":
          u.leaveTimer += dt;
          if (!u.driver.goal) u.driver.setGoal(nodePos(this.city, { i: this.city.i0, j: this.city.j0 + this.city.n }));
          break;
      }
      const input = u.driver.update(u.car, this.city, dt, u.mode === "pursue" ? 45 : 25, closed);
      stepCar(u.car, input, POLICE_CAR, dt, this.city, this.obstacles());
    }
    this.units = this.units.filter((u) => !(u.mode === "leave" && u.leaveTimer > 15));
  }

  /** Lamps, signals, signs, hydrants, bins and benches: every moving car can hit them. */
  readonly street: Street;

  private streetCollisions() {
    this.street.sync();
    const spec = PLAYER_CAR;
    const run = (car: CarState, player: boolean) => {
      const before = this.street.hits.length;
      // Up on a raised road or in the air, the street furniture is far below.
      const impact = (car.y ?? 0) > 2 ? 0 : this.street.collide(car, spec.radius, spec.half);
      for (const hit of this.street.hits.splice(before)) this.events.push({ type: "street", hit, player });
      if (impact > 8) car.damage = Math.min(100, car.damage + (impact - 8) * 1.6);
      if (player && impact > 4) this.events.push({ type: "crash", speed: impact });
    };
    if (!this.onFoot) run(this.player, true);
    for (const u of this.units) run(u.car, false);
    for (const t of this.traffic.cars) run(t.car, false);
    this.street.hits.length = 0;
  }

  private carCollisions() {
    const car = PLAYER_CAR.radius;
    const half = PLAYER_CAR.half;
    const bodies: Array<{ car: CarState; r: number; h: number; traffic?: TrafficCar; police?: boolean }> = [
      { car: this.player, r: this.onFoot ? PERSON_RADIUS : car, h: this.onFoot ? 0 : half },
      ...this.units.map((u) => ({ car: u.car, r: car, h: half, police: true })),
      ...this.traffic.cars.map((t) => ({ car: t.car, r: car, h: half, traffic: t })),
      ...this.parked.map((p) => ({ car: p.car, r: car, h: half })),
    ];
    for (let a = 0; a < bodies.length; a++) {
      for (let b = a + 1; b < bodies.length; b++) {
        const A = bodies[a].car;
        const B = bodies[b].car;
        // One on a raised road, one under it: they do not touch.
        if (Math.abs((A.y ?? 0) - (B.y ?? 0)) > 2) continue;
        const r = bodies[a].r + bodies[b].r;
        const reach = r + bodies[a].h + bodies[b].h;
        if (Math.abs(B.pos.x - A.pos.x) >= reach || Math.abs(B.pos.z - A.pos.z) >= reach) continue;
        // Bodies are capsules: find the closest points of their two core lines.
        const [pa, pb] = closestOnSegments(A, bodies[a].h, B, bodies[b].h);
        const dx = pb.x - pa.x;
        const dz = pb.z - pa.z;
        const d = Math.hypot(dx, dz);
        if (d >= r || d < 1e-6) continue;
        const nx = dx / d;
        const nz = dz / d;
        // A person is light: a car pushes them aside and does not slow.
        const share = a === 0 && this.onFoot ? 1 : 0.5;
        A.pos = { x: A.pos.x - nx * (r - d) * share, z: A.pos.z - nz * (r - d) * share };
        B.pos = { x: B.pos.x + nx * (r - d) * (1 - share), z: B.pos.z + nz * (r - d) * (1 - share) };
        if (a === 0 && this.onFoot) {
          const rel = (A.vel.x - B.vel.x) * nx + (A.vel.z - B.vel.z) * nz;
          if (rel <= 0) continue;
          A.vel = { x: A.vel.x - nx * rel, z: A.vel.z - nz * rel };
          if (rel > 4) {
            A.damage = Math.min(100, A.damage + rel * 4);
            this.events.push({ type: "crash", speed: rel });
            if (A.damage < 100) this.say("You got hit by a car.");
          }
          continue;
        }
        // Two cars: a real impulse at the point where their bodies touch, so a hit
        // off centre spins both, a T-bone shoves the struck car sideways, and a
        // glancing hit scrapes along instead of stopping dead.
        const cx = pa.x + nx * bodies[a].r;
        const cz = pa.z + nz * bodies[a].r;
        const rel = carImpulse(A, B, cx, cz, nx, nz);
        if (rel <= 0) continue;
        if (rel > 5) {
          for (const body of [bodies[a], bodies[b]]) if (body.traffic) this.traffic.knock(body.traffic);
        }
        if (rel <= 8) continue;
        A.damage = Math.min(100, A.damage + rel * 0.8);
        B.damage = Math.min(100, B.damage + rel * 0.8);
        if (a !== 0) continue;
        this.events.push({ type: "crash", speed: rel });
        if (bodies[b].police) {
          if (this.phase === "escape" && this.bumpCooldown <= 0 && this.heat > 0) {
            this.bumpCooldown = 6;
            this.raiseHeat("You rammed a police car. Heat is up.");
          }
        } else if (bodies[b].traffic) {
          this.witness();
        }
      }
    }
  }

  /** You knocked someone down. Bystanders call it in during a chase. */
  pedestrianHit(speed: number) {
    if (this.over) return;
    this.events.push({ type: "crash", speed: Math.min(14, 6 + speed * 0.4) });
    this.player.damage = Math.min(100, this.player.damage + 1 + speed * 0.1);
    if (this.phase === "escape" && this.heat > 0 && !this.spotted && this.witnessCooldown <= 0) {
      this.witnessCooldown = 10;
      this.lastSeen = { ...this.player.pos };
      this.lastSeenVel = { ...this.player.vel };
      this.unseenFor = 0;
      this.radio(`Dispatch, a caller reports a pedestrian struck at ${crossStreets(this.city, this.player.pos)}.`, "dispatch");
    }
  }

  /** A driver you hit calls it in: the police learn where you are, but you are not in sight. */
  private witness(carjack = false) {
    if (this.phase !== "escape" || this.heat <= 0 || this.spotted || (!carjack && this.witnessCooldown > 0)) return;
    this.witnessCooldown = 10;
    this.lastSeen = { ...this.player.pos };
    this.lastSeenVel = { ...this.player.vel };
    this.unseenFor = 0;
    if (carjack) {
      this.radio(`Dispatch, a driver reports a carjacking at ${crossStreets(this.city, this.player.pos)}. Suspect took the car.`, "dispatch");
      return;
    }
    this.radio(`Dispatch, a caller reports a hit and run at ${crossStreets(this.city, this.player.pos)}.`, "dispatch");
    this.say("A driver you hit called the police.");
  }

  /** The nearest car the player can get into, if one is in reach. */
  nearestCar(): { car: CarState; parked?: ParkedCar; traffic?: TrafficCar } | null {
    if (!this.onFoot) return null;
    let best: { car: CarState; parked?: ParkedCar; traffic?: TrafficCar } | null = null;
    let bestD = ENTER_RANGE;
    for (const p of this.parked) {
      const d = dist(p.car.pos, this.player.pos);
      if (d < bestD) {
        bestD = d;
        best = { car: p.car, parked: p };
      }
    }
    for (const t of this.traffic.cars) {
      const d = dist(t.car.pos, this.player.pos);
      if (d < bestD) {
        bestD = d;
        best = { car: t.car, traffic: t };
      }
    }
    return best;
  }

  /** Get out of the car, or into the nearest one. Taking a car with a driver in it is theft. */
  toggleCar() {
    if (this.over) return;
    if (!this.onFoot) {
      if (this.phase === "robbing") {
        this.say("The crew needs you at the wheel.");
        return;
      }
      openDoor(this.player, -1, false, this.time, 0.45);
      if (len(this.player.vel) > EXIT_SPEED) {
        this.say("Slow down to get out.");
        return;
      }
      const c = this.player;
      // You stamp on the brake as you jump out.
      c.vel = { x: 0, z: 0 };
      // Step out on the driver's side, to the left of the nose.
      const side = { x: Math.cos(c.heading - Math.PI / 2), z: Math.sin(c.heading - Math.PI / 2) };
      this.parked.push({ id: this.nextParkedId++, car: c, look: this.ride.look, color: this.ride.color });
      const body = newCar({ x: c.pos.x + side.x * 1.9, z: c.pos.z + side.z * 1.9 }, c.heading);
      collide(body, PERSON_RADIUS, this.city, this.obstacles());
      body.damage = 0;
      this.player = body;
      this.onFoot = true;
      this.lookYaw = c.heading;
      return;
    }
    const near = this.nearestCar();
    if (!near) {
      this.say("No car close enough.");
      return;
    }
    if (near.parked) {
      this.parked = this.parked.filter((p) => p !== near.parked);
      this.ride = { look: near.parked.look, color: near.parked.color };
    } else if (near.traffic) {
      const t = near.traffic;
      this.traffic.cars = this.traffic.cars.filter((x) => x !== t);
      this.ride = { look: t.kind, color: t.color };
      t.car.vel = { x: 0, z: 0 };
      this.say(t.kind === "taxi" ? "You pulled the cabbie out. The cabbie is running for a phone." : "You pulled the driver out. The driver is running for a phone.");
      this.stolen += 1;
      this.witness(true);
    }
    openDoor(near.car, -1, false, this.time, 0.35);
    this.player = near.car;
    this.vehicle = near.car;
    this.onFoot = false;
  }

  /** True while the player's car is inside an alley, where a swap works. */
  inAlleyNow(): boolean {
    return inAlley(this.city, this.player.pos);
  }

  /** Speed of the player in km/h, for the HUD. */
  speedKmh(): number {
    return Math.round(len(this.player.vel) * 3.6);
  }
}

/** Closest points between two bodies' core lines (each along its heading, `h` either side of its centre). */
function closestOnSegments(A: CarState, ha: number, B: CarState, hb: number): [Vec2, Vec2] {
  const fa = { x: Math.cos(A.heading) * ha, z: Math.sin(A.heading) * ha };
  const fb = { x: Math.cos(B.heading) * hb, z: Math.sin(B.heading) * hb };
  const p1 = { x: A.pos.x - fa.x, z: A.pos.z - fa.z };
  const q1 = { x: B.pos.x - fb.x, z: B.pos.z - fb.z };
  const d1 = { x: fa.x * 2, z: fa.z * 2 };
  const d2 = { x: fb.x * 2, z: fb.z * 2 };
  const r = { x: p1.x - q1.x, z: p1.z - q1.z };
  const a = d1.x * d1.x + d1.z * d1.z;
  const e = d2.x * d2.x + d2.z * d2.z;
  const f = d2.x * r.x + d2.z * r.z;
  let s = 0;
  let t = 0;
  if (a < 1e-9 && e < 1e-9) return [A.pos, B.pos];
  if (a < 1e-9) t = clamp(f / e, 0, 1);
  else {
    const c = d1.x * r.x + d1.z * r.z;
    if (e < 1e-9) s = clamp(-c / a, 0, 1);
    else {
      const b = d1.x * d2.x + d1.z * d2.z;
      const den = a * e - b * b;
      s = den > 1e-9 ? clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  return [
    { x: p1.x + d1.x * s, z: p1.z + d1.z * s },
    { x: q1.x + d2.x * t, z: q1.z + d2.z * t },
  ];
}

/** Move the campaign to the next night after a run ends. */
export function advanceNight(campaign: Campaign): boolean {
  if (campaign.night >= NIGHTS) return false;
  campaign.night += 1;
  return true;
}
