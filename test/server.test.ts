import { afterEach, describe, expect, it, vi } from "vitest";
import { generateCity } from "../src/city/city";
import type { DispatchDecision, DispatchView, Dispatcher } from "../src/sim/dispatcher";
import { Driver } from "../src/sim/driver";
import { Game, newCampaign } from "../src/sim/game";
import {
  CallCap,
  allowedMoves,
  buildPrompt,
  createDispatchHandler,
  readRequest,
  toGameReply,
  type AskModel,
  type DispatchRequest,
  type ModelDecision,
} from "../server/dispatchCore";

const city = generateCity(4);

function view(over: Partial<DispatchView> = {}): DispatchView {
  return {
    time: 30,
    night: 3,
    heat: 2,
    spotted: true,
    lastSeen: { x: 100, z: 120 },
    lastSeenVel: { x: 12, z: 0 },
    secondsSinceSeen: 0,
    units: [{ id: 1, pos: { x: 10, z: 10 }, busy: false }],
    roadblocks: 0,
    heliActive: false,
    budget: 12,
    habits: ["2,3"],
    ...over,
  };
}

function body(v: DispatchView = view()) {
  return {
    view: v,
    grid: { n: city.n, step: city.blockSize + city.roadWidth, offset: city.roadWidth / 2 },
    streetsNS: city.streetsNS,
    streetsEW: city.streetsEW,
  };
}

const req = (v?: DispatchView) => readRequest(body(v)) as DispatchRequest;
const decision = (d: Partial<ModelDecision>): ModelDecision => ({
  kind: "hold",
  unitId: null,
  i: null,
  j: null,
  radius: null,
  line: "Copy.",
  ...d,
});

describe("dispatch server: request checks", () => {
  it("accepts the request the game sends", () => {
    expect(readRequest(body())).not.toBeNull();
  });

  it("rejects bad shapes and oversized fields", () => {
    expect(readRequest(null)).toBeNull();
    expect(readRequest({ ...body(), grid: { n: 99, step: 58, offset: 7 } })).toBeNull();
    expect(readRequest({ ...body(), streetsNS: ["x".repeat(200)] })).toBeNull();
    expect(readRequest(body(view({ heat: Number.NaN })))).toBeNull();
    expect(readRequest(body(view({ units: Array.from({ length: 40 }, (_, k) => ({ id: k, pos: { x: 0, z: 0 }, busy: false })) })))).toBeNull();
  });
});

describe("dispatch server: prompt", () => {
  it("names streets, allowed moves and habits", () => {
    const p = buildPrompt(req());
    expect(p).toContain(city.streetsNS[2]);
    expect(p).toContain("Allowed moves: send, roadblock, search, hold.");
    expect(p).toContain(`(2, 3) ${city.streetsNS[2]} and ${city.streetsEW[3]}`);
    expect(p).toContain("heading east at 12 m/s");
  });

  it("only allows moves the night unlocks and the budget covers", () => {
    expect(allowedMoves(view({ night: 1, budget: 30 }))).toEqual(["send", "hold"]);
    expect(allowedMoves(view({ night: 6, budget: 3 }))).toEqual(["send", "search", "hold"]);
    expect(allowedMoves(view({ night: 6, budget: 30, heliActive: true }))).not.toContain("heli");
  });
});

describe("dispatch server: model answers", () => {
  it("turns a node into the game's move shape", () => {
    const r = toGameReply(decision({ kind: "roadblock", i: 2, j: 3, line: " Block it. " }), req());
    expect(r).toEqual({ move: { kind: "roadblock", node: { i: 2, j: 3 } }, line: "Block it." });
    const s = toGameReply(decision({ kind: "send", unitId: 1, i: 1, j: 0 }), req()) as { move: { to: unknown } };
    expect(s.move.to).toEqual({ x: city.roadWidth / 2 + (city.blockSize + city.roadWidth), z: city.roadWidth / 2 });
  });

  it("refuses moves the game would refuse", () => {
    expect(toGameReply(decision({ kind: "heli" }), req())).toBeNull(); // locked on night 3
    expect(toGameReply(decision({ kind: "roadblock", i: 99, j: 0 }), req())).toBeNull();
    expect(toGameReply(decision({ kind: "send", unitId: 42, i: 1, j: 1 }), req())).toBeNull();
    expect(toGameReply(decision({ kind: "search", i: null, j: 1 }), req())).toBeNull();
  });
});

describe("dispatch server: spending cap", () => {
  it("limits calls per day and per address, and resets each day", () => {
    let t = Date.UTC(2027, 0, 10, 12);
    const cap = new CallCap({ dailyCalls: 2, minGapMs: 2000 }, () => t);
    expect(cap.take("a")).toBeNull();
    expect(cap.take("a")).toBe("too-fast");
    t += 2500;
    expect(cap.take("a")).toBeNull();
    expect(cap.take("b")).toBe("daily");
    t += 24 * 3600 * 1000;
    expect(cap.take("b")).toBeNull();
  });
});

describe("dispatch server: handler", () => {
  const post = (b: unknown) =>
    new Request("http://local/api/dispatch", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) });
  const make = (ask: AskModel, cap = new CallCap({ dailyCalls: 100, minGapMs: 0 })) =>
    createDispatchHandler({ ask, cap, allowOrigin: "*" });

  it("returns the model's move", async () => {
    const h = make(async (_s, prompt) => {
      expect(prompt).toContain("Pick one move.");
      return decision({ kind: "search", i: 2, j: 2, radius: 90, line: "Sweep it." });
    });
    const res = await h(post(body()));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.move.kind).toBe("search");
    expect(json.move.radius).toBe(90);
  });

  it("answers hold without a model call when nothing is affordable", async () => {
    const ask = vi.fn<AskModel>();
    const res = await make(ask)(post(body(view({ budget: 0.5 }))));
    expect(res.status).toBe(200);
    expect(ask).not.toHaveBeenCalled();
  });

  it("fails closed so the game falls back", async () => {
    expect((await make(async () => decision({}))(post("{not json"))).status).toBe(400);
    expect((await make(async () => decision({}))(post({ view: 1 }))).status).toBe(400);
    expect((await make(async () => { throw new Error("down"); })(post(body()))).status).toBe(502);
    expect((await make(async () => null)(post(body()))).status).toBe(502);
    expect((await make(async () => decision({ kind: "heli" }))(post(body()))).status).toBe(502);
    const tight = new CallCap({ dailyCalls: 0, minGapMs: 0 });
    expect((await make(async () => decision({}), tight)(post(body()))).status).toBe(429);
  });

  it("answers the browser's preflight", async () => {
    const res = await make(async () => null)(new Request("http://local/api/dispatch", { method: "OPTIONS" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("game with a slow AI dispatcher", () => {
  afterEach(() => vi.useRealTimers());

  it("covers a slow turn with a scripted move, then uses the late answer", async () => {
    vi.useFakeTimers();
    const slow: Dispatcher = {
      name: "ai",
      answerWithinMs: 1500,
      lateAnswerMs: 6000,
      decide: () =>
        new Promise<DispatchDecision>((r) => setTimeout(() => r({ move: { kind: "hold" }, line: "Late AI call." }), 3000)),
    };
    const c = generateCity(7);
    const game = new Game(c, newCampaign(), slow);
    game.selectJob(game.jobs[0].id);
    const bot = new Driver();
    const dt = 1 / 60;
    for (let t = 0; t < 120 && game.phase !== "escape"; t += dt) {
      bot.setGoalIfFar(game.job!.pos, 2);
      game.step(dt, { ...bot.update(game.player, c, dt, 20, new Set()), swap: false });
    }
    expect(game.phase).toBe("escape");
    // Sit still long enough for the first dispatch turn to start.
    for (let k = 0; k < 60; k++) game.step(dt, { throttle: 0, steer: 0, handbrake: true, swap: false });

    await vi.advanceTimersByTimeAsync(1600);
    expect(game.phase).toBe("escape");
    expect(game.radioLog.some((r) => r.source === "scripted")).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(game.radioLog.some((r) => r.source === "ai" && r.text === "Late AI call.")).toBe(true);
  });

  it("refuses a move the night has not unlocked", () => {
    const game = new Game(city, newCampaign());
    game.phase = "escape";
    game.heat = 3;
    game.budget = 30;
    game.applyDecision({ move: { kind: "heli" }, line: "Air One up." }, "ai");
    expect(game.radioLog.length).toBe(0);
    expect(game.budget).toBe(30);
  });
});

