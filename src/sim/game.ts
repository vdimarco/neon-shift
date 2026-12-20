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
import { Rect, Vec2, angleTo, dist, len } from "../core/math";
import { Rng } from "../core/rng";
import { CarInput, CarState, NO_INPUT, PLAYER_CAR, POLICE_CAR, forwardSpeed, newCar, stepCar } from "./car";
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
import { Traffic, TrafficCar } from "./traffic";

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
  | { type: "phase"; phase: Phase };

export interface PlayerInput extends CarInput {
  swap: boolean;
}

export interface Campaign {
  night: number;
  bank: number;
  /** Escape intersections from earlier nights, "i,j" to count. */
  habits: Record<string, number>;
  log: Array<{ night: number; job: string; outcome: Phase; take: number }>;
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
  player: CarState;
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
  escapeNode: string | null = null;

  units: PoliceUnit[] = [];
  roadblocks: Roadblock[] = [];
  /** Ordinary drivers on the city streets. */
  traffic: Traffic;
  private witnessCooldown = 0;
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
    this.jobs = jobsForNight(city, campaign.night);
    this.player = newCar(city.spawn, Math.PI / 2);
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
    return this.roadblocks.map((r) => r.rect);
  }

  step(dt: number, input: PlayerInput = { ...NO_INPUT, swap: false }) {
    if (this.phase === "briefing" || this.over || this.phase === "campaignOver") return;
    this.time += dt;
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);

    const res = stepCar(this.player, input, PLAYER_CAR, dt, this.city, this.obstacles());
    if (res.impact > 7) this.events.push({ type: "crash", speed: res.impact });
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
      [this.player, ...this.units.map((u) => u.car)],
      this.obstacles(),
      new Set(this.roadblocks.map((r) => `${r.node.i},${r.node.j}`)),
    );
    this.carCollisions();

    if (this.player.damage >= 100 && !this.over) this.end("wrecked");
  }

  private stepDrive() {
    if (!this.job) return;
    if (dist(this.player.pos, this.job.pos) < ROB_RADIUS && Math.abs(forwardSpeed(this.player)) < 3) {
      this.robTimer = 3 + this.job.risk;
      this.setPhase("robbing");
      this.say("Hold still. The crew is inside.");
    }
  }

  private stepRobbing(dt: number) {
    if (!this.job) return;
    if (dist(this.player.pos, this.job.pos) > ROB_RADIUS + 2) {
      this.setPhase("drive");
      this.say("You left the crew behind. Go back to the marker.");
      return;
    }
    this.robTimer -= dt;
    if (this.robTimer <= 0) {
      this.take = this.job.payout;
      this.heat = this.job.risk;
      this.lastSeen = { ...this.job.pos };
      this.lastSeenVel = { x: 0, z: 0 };
      this.spotted = true;
      this.witnessFor = 4;
      this.unseenFor = 0;
      this.budget = 4 + this.heat * 2;
      this.setPhase("escape");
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
      if (this.unseenFor > 5 + this.heat * 2) {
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
    const near = this.units.some((u) => u.mode !== "leave" && dist(u.car.pos, this.player.pos) < 5.5);
    if (near && Math.abs(forwardSpeed(this.player)) < 3) this.bustTimer += dt;
    else this.bustTimer = Math.max(0, this.bustTimer - dt * 2);
    if (this.bustTimer > 2.5) {
      this.end("busted");
      return;
    }

    // Car swap in an alley.
    if (input.swap && this.swapsLeft > 0) {
      if (!inAlley(this.city, this.player.pos)) this.say("Swap cars in an alley.");
      else if (this.spotted) this.say("Not while they can see you.");
      else {
        this.swapsLeft -= 1;
        this.swapped = !this.swapped;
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
    // A clean getaway keeps the whole take. A crash or an arrest loses half.
    const kept = outcome === "safe" ? this.take : Math.floor(this.take / 2 / 50) * 50;
    this.campaign.bank += kept;
    if (this.escapeNode && outcome === "safe") {
      this.campaign.habits[this.escapeNode] = (this.campaign.habits[this.escapeNode] ?? 0) + 1;
    }
    this.campaign.log.push({ night: this.night, job: this.job?.name ?? "", outcome, take: kept });
    this.setPhase(outcome);
    if (outcome === "safe") this.say(`Clean getaway. You banked $${kept}.`);
    if (outcome === "busted") {
      this.say(`Busted. You stashed half before they cuffed you: $${kept} saved.`);
      this.radio("Suspect in custody. Good work, everyone.", "dispatch");
    }
    if (outcome === "wrecked") this.say(`The car is wrecked. You got away on foot with $${kept}.`);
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

  private carCollisions() {
    const bodies: Array<{ car: CarState; traffic?: TrafficCar; police?: boolean }> = [
      { car: this.player },
      ...this.units.map((u) => ({ car: u.car, police: true })),
      ...this.traffic.cars.map((t) => ({ car: t.car, traffic: t })),
    ];
    const r = PLAYER_CAR.radius * 2;
    for (let a = 0; a < bodies.length; a++) {
      for (let b = a + 1; b < bodies.length; b++) {
        const A = bodies[a].car;
        const B = bodies[b].car;
        const dx = B.pos.x - A.pos.x;
        const dz = B.pos.z - A.pos.z;
        if (Math.abs(dx) >= r || Math.abs(dz) >= r) continue;
        const d = Math.hypot(dx, dz);
        if (d >= r || d < 1e-6) continue;
        const nx = dx / d;
        const nz = dz / d;
        const push = (r - d) / 2;
        A.pos = { x: A.pos.x - nx * push, z: A.pos.z - nz * push };
        B.pos = { x: B.pos.x + nx * push, z: B.pos.z + nz * push };
        const rel = (A.vel.x - B.vel.x) * nx + (A.vel.z - B.vel.z) * nz;
        if (rel <= 0) continue;
        A.vel = { x: A.vel.x - nx * rel * 0.6, z: A.vel.z - nz * rel * 0.6 };
        B.vel = { x: B.vel.x + nx * rel * 0.6, z: B.vel.z + nz * rel * 0.6 };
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

  /** A driver you hit calls it in: the police learn where you are, but you are not in sight. */
  private witness() {
    if (this.phase !== "escape" || this.heat <= 0 || this.spotted || this.witnessCooldown > 0) return;
    this.witnessCooldown = 10;
    this.lastSeen = { ...this.player.pos };
    this.lastSeenVel = { ...this.player.vel };
    this.unseenFor = 0;
    this.radio(`Dispatch, a caller reports a hit and run at ${crossStreets(this.city, this.player.pos)}.`, "dispatch");
    this.say("A driver you hit called the police.");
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

/** Move the campaign to the next night after a run ends. */
export function advanceNight(campaign: Campaign): boolean {
  if (campaign.night >= NIGHTS) return false;
  campaign.night += 1;
  return true;
}
