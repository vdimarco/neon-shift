/**
 * The AI police dispatcher, server side.
 *
 * The game posts what the police know. This module checks that request,
 * asks the model (Gemini when GEMINI_API_KEY is set, otherwise Claude) for
 * one move, checks the answer, and sends it back. It keeps
 * the model key on the server and caps how often the model is called.
 * Any failure returns an error code, and the game then uses its scripted
 * dispatcher, so a player never waits on the model.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { MOVE_COST, tacticsForNight, type DispatchMove, type DispatchView } from "../src/sim/dispatcher.js";
import { parseDecision } from "../src/sim/remoteDispatcher.js";

export const DEFAULT_MODEL = "claude-opus-5-5";
const MAX_BODY_BYTES = 16_000;

// ---- Request checks --------------------------------------------------------

export interface DispatchRequest {
  view: DispatchView;
  grid: { n: number; step: number; offset: number };
  streetsNS: string[];
  streetsEW: string[];
}

const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const vec = (v: unknown): v is { x: number; z: number } =>
  !!v && typeof v === "object" && num((v as { x: unknown }).x) && num((v as { z: unknown }).z);
const names = (a: unknown, max: number): a is string[] =>
  Array.isArray(a) && a.length <= max && a.every((s) => typeof s === "string" && s.length <= 40);

/** Returns the request if every field has the right shape and size, else null. */
export function readRequest(raw: unknown): DispatchRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const g = r.grid as Record<string, unknown> | undefined;
  if (!g || !num(g.n) || !Number.isInteger(g.n) || g.n < 2 || g.n > 20) return null;
  if (!num(g.step) || g.step <= 0 || g.step > 500 || !num(g.offset)) return null;
  if (!names(r.streetsNS, 21) || !names(r.streetsEW, 21)) return null;
  if (r.streetsNS.length !== g.n + 1 || r.streetsEW.length !== g.n + 1) return null;

  const v = r.view as Record<string, unknown> | undefined;
  if (!v) return null;
  for (const k of ["time", "night", "heat", "secondsSinceSeen", "roadblocks", "budget"]) if (!num(v[k])) return null;
  if (typeof v.spotted !== "boolean" || typeof v.heliActive !== "boolean") return null;
  if (v.lastSeen !== null && !vec(v.lastSeen)) return null;
  if (v.lastSeenVel !== null && !vec(v.lastSeenVel)) return null;
  if (!names(v.habits, 10)) return null;
  if (!Array.isArray(v.units) || v.units.length > 16) return null;
  for (const u of v.units as Array<Record<string, unknown>>) {
    if (!u || !num(u.id) || !vec(u.pos) || typeof u.busy !== "boolean") return null;
  }
  return {
    view: v as unknown as DispatchView,
    grid: { n: g.n, step: g.step, offset: g.offset },
    streetsNS: r.streetsNS,
    streetsEW: r.streetsEW,
  };
}

// ---- Prompt ----------------------------------------------------------------

export const SYSTEM_PROMPT = `You are the police dispatcher in Night Shift, a top-down getaway game set in an invented snowy lake city at night.
A player has robbed a business and is driving away. You command the police. Each turn you pick exactly one move.

The map is a grid of intersections. Node (i, j) is where north-south street i crosses east-west street j.
i grows to the east and j grows to the south. The lake is on the south edge.

Moves and what each costs from the budget:
- send: send a unit to a node. Set unitId to an idle unit's id, or null to call a new unit. Cost 2.
- roadblock: close the node to traffic. Cost 4.
- heli: put the helicopter up over the last seen place. Cost 10.
- search: sweep the blocks around a node. Set radius in metres (30 to 200). Cost 1.
- hold: do nothing this turn. Cost 0.
Only pick a move that is in the allowed list and that the budget covers. Fill only the fields your move uses and set the rest to null.

How to play the police well:
- When the suspect is spotted, send units ahead of the suspect along the heading, not to where the suspect is now.
- When the suspect went quiet, search where the suspect could be by now. The longer the silence, the wider the search.
- The player's habits list the intersections the player escaped through on earlier nights, most used first. Use them for roadblocks.
- Do not waste budget. Hold when nothing useful is possible.

Write "line" as one short police radio call of 20 words or fewer. Use the street names you are given. Use no real place names, no real police codes and no names of other games.`;

export interface NodeRef {
  i: number;
  j: number;
}

export function nodeOf(req: DispatchRequest, p: { x: number; z: number }): NodeRef {
  const { n, step, offset } = req.grid;
  const clamp = (k: number) => Math.max(0, Math.min(n, Math.round((k - offset) / step)));
  return { i: clamp(p.x), j: clamp(p.z) };
}

export function nodeCenter(req: DispatchRequest, nd: NodeRef): { x: number; z: number } {
  return { x: req.grid.offset + nd.i * req.grid.step, z: req.grid.offset + nd.j * req.grid.step };
}

const label = (req: DispatchRequest, nd: NodeRef) =>
  `(${nd.i}, ${nd.j}) ${req.streetsNS[nd.i]} and ${req.streetsEW[nd.j]}`;

function heading(v: { x: number; z: number } | null): string {
  if (!v || (Math.abs(v.x) < 0.5 && Math.abs(v.z) < 0.5)) return "not moving";
  const speed = Math.round(Math.hypot(v.x, v.z));
  const dir = Math.abs(v.x) > Math.abs(v.z) ? (v.x > 0 ? "east" : "west") : v.z > 0 ? "south" : "north";
  return `${dir} at ${speed} m/s`;
}

/** The moves this night unlocks that the budget can pay for. Hold is always allowed. */
export function allowedMoves(view: DispatchView): DispatchMove["kind"][] {
  const unlocked = tacticsForNight(view.night);
  return (Object.keys(MOVE_COST) as DispatchMove["kind"][]).filter(
    (k) => unlocked.has(k) && MOVE_COST[k] <= view.budget && !(k === "heli" && view.heliActive),
  );
}

/** Turn the request into the text the model reads. Node indices come with street names. */
export function buildPrompt(req: DispatchRequest): string {
  const v = req.view;
  const lines = [
    `Night ${v.night} of 10. Heat ${v.heat} of 5. Budget ${v.budget.toFixed(1)}.`,
    `Allowed moves: ${allowedMoves(v).join(", ")}.`,
    `Grid: nodes 0 to ${req.grid.n} each way. North-south streets by i: ${req.streetsNS.map((s, k) => `${k} ${s}`).join("; ")}.`,
    `East-west streets by j: ${req.streetsEW.map((s, k) => `${k} ${s}`).join("; ")}.`,
    v.lastSeen
      ? `Suspect ${v.spotted ? "is in sight" : `was last seen ${Math.round(v.secondsSinceSeen)} s ago`} at ${label(req, nodeOf(req, v.lastSeen))}, heading ${heading(v.lastSeenVel)}.`
      : "Nobody has seen the suspect yet.",
    v.units.length
      ? `Units: ${v.units.map((u) => `${u.id} at ${label(req, nodeOf(req, u.pos))}${u.busy ? " (in pursuit)" : " (idle)"}`).join("; ")}.`
      : "No units on the road.",
    `Roadblocks up: ${v.roadblocks}. Helicopter: ${v.heliActive ? "in the air" : "on the ground"}.`,
    v.habits.length
      ? `Player habits: ${v.habits
          .map((h) => {
            const [i, j] = h.split(",").map(Number);
            return Number.isInteger(i) && Number.isInteger(j) && i <= req.grid.n && j <= req.grid.n
              ? label(req, { i, j })
              : null;
          })
          .filter(Boolean)
          .join("; ")}.`
      : "No habits known yet.",
    "Pick one move.",
  ];
  return lines.join("\n");
}

// ---- Model answer ----------------------------------------------------------

export const DecisionSchema = z.object({
  kind: z.enum(["send", "roadblock", "heli", "search", "hold"]),
  unitId: z.number().int().nullable(),
  i: z.number().int().nullable(),
  j: z.number().int().nullable(),
  radius: z.number().nullable(),
  line: z.string(),
});
export type ModelDecision = z.infer<typeof DecisionSchema>;

/**
 * Turn the model's answer into the shape the game reads, then run the
 * game's own check on it. Returns null for a move the game would refuse.
 */
export function toGameReply(d: ModelDecision, req: DispatchRequest): { move: unknown; line: string } | null {
  if (!allowedMoves(req.view).includes(d.kind)) return null;
  const node = d.i !== null && d.j !== null ? { i: d.i, j: d.j } : null;
  const onMap = node && node.i >= 0 && node.j >= 0 && node.i <= req.grid.n && node.j <= req.grid.n;
  let move: unknown;
  switch (d.kind) {
    case "hold":
    case "heli":
      move = { kind: d.kind };
      break;
    case "send":
      if (!onMap) return null;
      if (d.unitId !== null && !req.view.units.some((u) => u.id === d.unitId)) return null;
      move = { kind: "send", unitId: d.unitId, to: nodeCenter(req, node) };
      break;
    case "roadblock":
      if (!onMap) return null;
      move = { kind: "roadblock", node };
      break;
    case "search":
      if (!onMap) return null;
      move = { kind: "search", center: nodeCenter(req, node), radius: d.radius ?? 70 };
      break;
  }
  const reply = { move, line: d.line.trim() };
  return parseDecision(reply, req.grid) ? reply : null;
}

// ---- Spending cap ----------------------------------------------------------

export interface Limits {
  /** Model calls allowed per day across all players. */
  dailyCalls: number;
  /** Least time between two calls from one address, in ms. */
  minGapMs: number;
}

/** A simple in-memory cap. It resets when the server restarts, so also set a spend limit on the API account. */
export class CallCap {
  private day = "";
  private used = 0;
  private lastByIp = new Map<string, number>();
  constructor(private limits: Limits, private now: () => number = Date.now) {}

  /** Returns null when the call may go ahead, or the reason it may not. */
  take(ip: string): "daily" | "too-fast" | null {
    const t = this.now();
    const today = new Date(t).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used = 0;
      this.lastByIp.clear();
    }
    if (this.used >= this.limits.dailyCalls) return "daily";
    const last = this.lastByIp.get(ip);
    if (last !== undefined && t - last < this.limits.minGapMs) return "too-fast";
    if (this.lastByIp.size > 10_000) this.lastByIp.clear();
    this.lastByIp.set(ip, t);
    this.used += 1;
    return null;
  }

  get callsToday(): number {
    return this.used;
  }
}

// ---- Handler ---------------------------------------------------------------

/** The one call the handler makes to the model. Tests swap in a fake. */
export type AskModel = (system: string, prompt: string) => Promise<ModelDecision | null>;

export function claudeAsker(client: Anthropic, model: string): AskModel {
  return async (system, prompt) => {
    const res = await client.beta.messages.parse(
      {
        model,
        max_tokens: 2048,
        betas: ["server-side-fallback-2026-07-01"],
        // If a safety check declines, the API retries on a fallback model in the same call.
        fallbacks: "default",
        output_config: { effort: "low", format: betaZodOutputFormat(DecisionSchema) },
        system,
        messages: [{ role: "user", content: prompt }],
      },
      { timeout: 8_000, maxRetries: 0 },
    );
    if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") return null;
    return res.parsed_output;
  };
}

/** The move, as plain JSON Schema for Gemini's structured output. */
const DECISION_JSON_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["send", "roadblock", "heli", "search", "hold"] },
    unitId: { type: "integer", description: "Unit to send, for kind send. Leave out for any free unit." },
    i: { type: "integer", description: "Node column, for send, roadblock and search." },
    j: { type: "integer", description: "Node row, for send, roadblock and search." },
    radius: { type: "number", description: "Search radius in metres, for search." },
    line: { type: "string", description: "One short radio line in the dispatcher's voice." },
  },
  required: ["kind", "line"],
};

export class GeminiError extends Error {
  constructor(readonly status: number) {
    super(`gemini ${status}`);
  }
}

export const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

/** Ask Gemini for one move as JSON. The key stays on the server. */
export function geminiAsker(apiKey: string, model: string, fetchFn: typeof fetch = fetch): AskModel {
  return async (system, prompt) => {
    const res = await fetchFn(`${GEMINI_API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: DECISION_JSON_SCHEMA } },
          // Older field names, for models that read only these.
          responseMimeType: "application/json",
          maxOutputTokens: 1024,
        },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new GeminiError(res.status);
    const body = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return parseGeminiDecision(text);
  };
}

/** Read Gemini's JSON text into a decision, or null when it does not fit. */
export function parseGeminiDecision(text: string): ModelDecision | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const opt = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const out = DecisionSchema.safeParse({
    kind: raw.kind,
    unitId: opt(raw.unitId) === null ? null : Math.round(raw.unitId as number),
    i: opt(raw.i) === null ? null : Math.round(raw.i as number),
    j: opt(raw.j) === null ? null : Math.round(raw.j as number),
    radius: opt(raw.radius),
    line: typeof raw.line === "string" ? raw.line : "",
  });
  return out.success ? out.data : null;
}

export interface HandlerOptions {
  ask: AskModel;
  cap: CallCap;
  /** Value for Access-Control-Allow-Origin. Use the game's own address in production. */
  allowOrigin: string;
  log?: (msg: string) => void;
}

export function createDispatchHandler(opts: HandlerOptions): (req: Request) => Promise<Response> {
  const cors = {
    "access-control-allow-origin": opts.allowOrigin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });
  const log = opts.log ?? (() => {});

  return async (request) => {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json(405, { error: "method" });

    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return json(413, { error: "too-large" });
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return json(400, { error: "bad-json" });
    }
    const req = readRequest(raw);
    if (!req) return json(400, { error: "bad-request" });

    // Nothing to decide: answer without a model call.
    if (allowedMoves(req.view).every((k) => k === "hold")) return json(200, { move: { kind: "hold" }, line: "" });

    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const capped = opts.cap.take(ip);
    if (capped) return json(429, { error: capped });

    let decision: ModelDecision | null;
    try {
      decision = await opts.ask(SYSTEM_PROMPT, buildPrompt(req));
    } catch (err) {
      if (err instanceof GeminiError) {
        log(`model error ${err.status}`);
        return json(err.status === 429 ? 429 : 502, { error: err.status === 429 ? "model-rate-limit" : "model" });
      }
      if (err instanceof Anthropic.RateLimitError) {
        log("model rate limit");
        return json(429, { error: "model-rate-limit" });
      }
      if (err instanceof Anthropic.APIError) {
        log(`model error ${err.status}`);
        return json(502, { error: "model" });
      }
      log(`model call failed: ${(err as Error).message}`);
      return json(502, { error: "model" });
    }
    if (!decision) return json(502, { error: "no-decision" });
    const reply = toGameReply(decision, req);
    if (!reply) {
      log(`refused model move: ${decision.kind}`);
      return json(502, { error: "bad-move" });
    }
    return json(200, reply);
  };
}

/** Build the handler from environment settings. */
export function handlerFromEnv(env: Record<string, string | undefined>): (req: Request) => Promise<Response> {
  const ask = env.GEMINI_API_KEY
    ? geminiAsker(env.GEMINI_API_KEY, env.DISPATCH_MODEL || DEFAULT_GEMINI_MODEL)
    : claudeAsker(new Anthropic(), env.DISPATCH_MODEL || DEFAULT_MODEL);
  return createDispatchHandler({
    ask,
    cap: new CallCap({
      dailyCalls: Number(env.DISPATCH_DAILY_CALLS) || 2000,
      minGapMs: Number(env.DISPATCH_MIN_GAP_MS) || 2000,
    }),
    allowOrigin: env.DISPATCH_ALLOW_ORIGIN || "*",
    log: (m) => console.warn(`[dispatch] ${m}`),
  });
}
