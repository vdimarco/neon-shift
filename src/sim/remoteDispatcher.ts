import { type City, windowOrigin } from "../city/city.js";
import type { Vec2 } from "../core/math.js";
import type { DispatchDecision, DispatchMove, DispatchView, Dispatcher } from "./dispatcher.js";

const KINDS = new Set(["send", "roadblock", "heli", "search", "hold"]);

/** Check a move that came back from the server before the game uses it. */
export function parseDecision(raw: unknown, grid: { n: number }): DispatchDecision | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { move?: Record<string, unknown>; line?: unknown };
  const m = r.move;
  if (!m || typeof m.kind !== "string" || !KINDS.has(m.kind)) return null;
  const line = typeof r.line === "string" ? r.line.slice(0, 160) : "";
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  let move: DispatchMove | null = null;
  switch (m.kind) {
    case "hold":
    case "heli":
      move = { kind: m.kind };
      break;
    case "send": {
      const to = m.to as Record<string, unknown> | undefined;
      const x = num(to?.x);
      const z = num(to?.z);
      if (x === null || z === null) return null;
      move = { kind: "send", unitId: num(m.unitId), to: { x, z } };
      break;
    }
    case "roadblock": {
      const node = m.node as Record<string, unknown> | undefined;
      const i = num(node?.i);
      const j = num(node?.j);
      if (i === null || j === null || i < 0 || j < 0 || i > grid.n || j > grid.n) return null;
      move = { kind: "roadblock", node: { i: Math.round(i), j: Math.round(j) } };
      break;
    }
    case "search": {
      const c = m.center as Record<string, unknown> | undefined;
      const x = num(c?.x);
      const z = num(c?.z);
      const radius = num(m.radius) ?? 70;
      if (x === null || z === null) return null;
      move = { kind: "search", center: { x, z }, radius: Math.min(200, Math.max(30, radius)) };
      break;
    }
  }
  return move ? { move, line } : null;
}

/**
 * Asks the game's server for the next police move. The server holds the
 * model key and a spending cap. Any failure falls back to the scripted
 * dispatcher, so players never pay and never wait.
 */
export class RemoteDispatcher implements Dispatcher {
  readonly name = "ai";
  /** The game waits this long before it covers the turn with a scripted move. */
  readonly answerWithinMs = 1500;
  /** A slower answer still counts if it lands within this time. */
  readonly lateAnswerMs = 6000;
  constructor(private url: string) {}

  async decide(view: DispatchView, city: City): Promise<DispatchDecision> {
    // The server works on a small grid from node 0 to n. The city has no edge, so
    // send the window as that grid and move the answer back to city positions.
    const o = windowOrigin(city);
    const local = (p: Vec2): Vec2 => ({ x: p.x - o.x, z: p.z - o.z });
    const localView: DispatchView = {
      ...view,
      lastSeen: view.lastSeen && local(view.lastSeen),
      units: view.units.map((u) => ({ ...u, pos: local(u.pos) })),
      habits: view.habits.map((h) => {
        const [i, j] = h.split(",").map(Number);
        return `${i - city.i0},${j - city.j0}`;
      }),
    };
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        view: localView,
        grid: { n: city.n, step: city.blockSize + city.roadWidth, offset: city.roadWidth / 2 },
        streetsNS: city.streetsNS,
        streetsEW: city.streetsEW,
      }),
    });
    if (!res.ok) throw new Error(`dispatch ${res.status}`);
    const parsed = parseDecision(await res.json(), city);
    if (!parsed) throw new Error("bad dispatch reply");
    const back = (p: Vec2): Vec2 => ({ x: p.x + o.x, z: p.z + o.z });
    const m = parsed.move;
    if (m.kind === "send") parsed.move = { ...m, to: back(m.to) };
    if (m.kind === "search") parsed.move = { ...m, center: back(m.center) };
    if (m.kind === "roadblock") parsed.move = { ...m, node: { i: m.node.i + city.i0, j: m.node.j + city.j0 } };
    return parsed;
  }
}
