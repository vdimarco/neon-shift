import { type City, compassHeading, crossStreets, nearestNode, nodePos } from "../city/city.js";
import { type Vec2, dist } from "../core/math.js";
import { Rng } from "../core/rng.js";

/** What the dispatcher knows when it picks a move. It never sees more than the police do. */
export interface DispatchView {
  time: number;
  night: number;
  heat: number;
  spotted: boolean;
  /** Where the police last saw the player, if ever. */
  lastSeen: Vec2 | null;
  /** Direction of travel when last seen, in m/s. */
  lastSeenVel: Vec2 | null;
  secondsSinceSeen: number;
  units: Array<{ id: number; pos: Vec2; busy: boolean }>;
  roadblocks: number;
  heliActive: boolean;
  budget: number;
  /** Intersections the player used to escape on earlier nights, most used first. */
  habits: string[];
}

export type DispatchMove =
  | { kind: "send"; unitId: number | null; to: Vec2 }
  | { kind: "roadblock"; node: { i: number; j: number } }
  | { kind: "heli" }
  | { kind: "search"; center: Vec2; radius: number }
  | { kind: "hold" };

export interface DispatchDecision {
  move: DispatchMove;
  /** One short radio line, read over the police radio. */
  line: string;
}

export interface Dispatcher {
  readonly name: string;
  /** For a slow dispatcher: after this many ms the game covers the turn with a scripted move. */
  readonly answerWithinMs?: number;
  /** For a slow dispatcher: an answer that lands later than this is dropped. */
  readonly lateAnswerMs?: number;
  decide(view: DispatchView, city: City): DispatchDecision | Promise<DispatchDecision>;
}

export const MOVE_COST: Record<DispatchMove["kind"], number> = {
  send: 2,
  roadblock: 4,
  heli: 10,
  search: 1,
  hold: 0,
};

/** Tactics the dispatcher unlocks night by night. */
export function tacticsForNight(night: number): Set<DispatchMove["kind"]> {
  const t = new Set<DispatchMove["kind"]>(["send", "hold"]);
  if (night >= 2) t.add("search");
  if (night >= 3) t.add("roadblock");
  if (night >= 5) t.add("heli");
  return t;
}

export function maxUnits(heat: number): number {
  return Math.min(8, 1 + heat * 2);
}

const quietFor = (s: number) => (s < 15 ? "just now" : s < 60 ? "under a minute ago" : "over a minute ago");

/** A callsign the radio can say: units count 1 to 20, then start again. */
export const callSign = (id: number) => `Unit ${((Math.max(1, id) - 1) % 20) + 1}`;

/** Write the radio line for a move, using real street names from the city. */
export function radioLine(move: DispatchMove, view: DispatchView, city: City, unitCall: string): string {
  const where = view.lastSeen ? crossStreets(city, view.lastSeen) : "the job site";
  const heading = view.lastSeenVel ? compassHeading(view.lastSeenVel.x, view.lastSeenVel.z) : "nowhere";
  const moving = heading === "nowhere" ? "stationary" : `heading ${heading}`;
  switch (move.kind) {
    case "send":
      return view.spotted
        ? `${unitCall}, suspect at ${where}, ${moving}. Pursue.`
        : `${unitCall}, head to ${where}. ${heading === "nowhere" ? "Suspect was stationary." : `Last seen going ${heading}.`}`;
    case "roadblock": {
      const p = nodePos(city, move.node);
      return `All units, roadblock going up at ${crossStreets(city, p)}.`;
    }
    case "heli":
      return `Air One, you're cleared. Light up ${where}.`;
    case "search":
      return `Units, sweep the blocks around ${where}. Suspect went quiet ${quietFor(view.secondsSinceSeen)}.`;
    case "hold":
      return view.heat > 0 ? "Dispatch, holding. Keep your eyes open." : "";
  }
}

/**
 * The fallback dispatcher. It follows fixed rules and never calls a server,
 * so the game always plays for free. A language-model dispatcher replaces
 * it when the server is up.
 */
export class ScriptedDispatcher implements Dispatcher {
  readonly name = "scripted";
  private rng: Rng;
  private callSign = 1;

  constructor(seed: number) {
    this.rng = new Rng(seed ^ 0x5eed);
  }

  decide(view: DispatchView, city: City): DispatchDecision {
    const move = this.pick(view, city);
    const unitCall = move.kind === "send" && move.unitId !== null ? callSign(move.unitId) : callSign(this.nextCall());
    return { move, line: radioLine(move, view, city, unitCall) };
  }

  private nextCall(): number {
    this.callSign = (this.callSign % 12) + 1;
    return this.callSign;
  }

  private pick(view: DispatchView, city: City): DispatchMove {
    const can = tacticsForNight(view.night);
    const afford = (k: DispatchMove["kind"]) => can.has(k) && view.budget >= MOVE_COST[k];
    if (view.heat <= 0 || !view.lastSeen) return { kind: "hold" };

    // High heat brings the helicopter.
    if (view.heat >= 4 && !view.heliActive && afford("heli")) return { kind: "heli" };

    // Cut off the road ahead of the player.
    if (view.spotted && view.heat >= 2 && view.roadblocks < Math.floor(view.heat / 2) + 1 && afford("roadblock")) {
      const ahead = view.lastSeenVel ?? { x: 0, z: 0 };
      const lookAhead = 90;
      const sp = Math.hypot(ahead.x, ahead.z) || 1;
      const p = { x: view.lastSeen.x + (ahead.x / sp) * lookAhead, z: view.lastSeen.z + (ahead.z / sp) * lookAhead };
      const node = nearestNode(city, p);
      return { kind: "roadblock", node };
    }

    // Habit: pre-block a route the player likes, once they are on the run.
    if (view.habits.length && view.heat >= 2 && view.roadblocks === 0 && afford("roadblock") && this.rng.chance(0.5)) {
      const [i, j] = view.habits[0].split(",").map(Number);
      return { kind: "roadblock", node: { i, j } };
    }

    const free = view.units.filter((u) => !u.busy);
    if (view.spotted) {
      if (view.units.length < maxUnits(view.heat) && afford("send")) {
        return { kind: "send", unitId: null, to: view.lastSeen };
      }
      if (free.length && afford("send")) {
        const nearest = free.sort((a, b) => dist(a.pos, view.lastSeen!) - dist(b.pos, view.lastSeen!))[0];
        return { kind: "send", unitId: nearest.id, to: view.lastSeen };
      }
      return { kind: "hold" };
    }

    // Lost contact: sweep where the player was heading.
    if (afford("search")) {
      const v = view.lastSeenVel ?? { x: 0, z: 0 };
      const guess = { x: view.lastSeen.x + v.x * Math.min(view.secondsSinceSeen, 6), z: view.lastSeen.z + v.z * Math.min(view.secondsSinceSeen, 6) };
      return { kind: "search", center: guess, radius: 60 + view.secondsSinceSeen * 8 };
    }
    if (afford("send") && view.units.length < maxUnits(view.heat)) {
      return { kind: "send", unitId: null, to: view.lastSeen };
    }
    return { kind: "hold" };
  }
}
