import { describe, expect, it } from "vitest";
import { CallCap } from "../server/dispatchCore";
import { parseGeminiDecision } from "../server/dispatchCore";
import { createVoiceHandler, readVoiceRequest, voiceFor, wavFromPcm } from "../server/voiceCore";

describe("gemini dispatcher answers", () => {
  it("reads a move with missing optional fields", () => {
    const d = parseGeminiDecision('```json\n{"kind":"roadblock","i":3,"j":4,"line":"Block Pine and 4th."}\n```');
    expect(d).toEqual({ kind: "roadblock", unitId: null, i: 3, j: 4, radius: null, line: "Block Pine and 4th." });
  });
  it("refuses an unknown move", () => {
    expect(parseGeminiDecision('{"kind":"fly","line":"x"}')).toBeNull();
  });
});

describe("radio voice", () => {
  it("checks the request", () => {
    expect(readVoiceRequest({ text: "  All units,  go. ", speaker: "x", urgency: 5 })).toEqual({ text: "All units, go.", speaker: "desk", urgency: 1 });
    expect(readVoiceRequest({ text: "" })).toBeNull();
    expect(readVoiceRequest({ text: "a".repeat(300) })).toBeNull();
  });
  it("gives the desk and the field different voices, and urgency changes the style", () => {
    expect(voiceFor("desk", 0).voice).not.toBe(voiceFor("field", 0).voice);
    expect(voiceFor("field", 1).style).toMatch(/urgent/);
  });
  it("wraps PCM in a WAV header", () => {
    const w = wavFromPcm(new Uint8Array(10));
    expect(String.fromCharCode(...w.slice(0, 4))).toBe("RIFF");
    expect(w.length).toBe(54);
  });
  it("returns audio from the speaker, and an error code when it fails", async () => {
    const ok = createVoiceHandler({ speak: async () => wavFromPcm(new Uint8Array(4)), cap: new CallCap({ dailyCalls: 10, minGapMs: 0 }), allowOrigin: "*" });
    const r = await ok(new Request("http://x/api/voice", { method: "POST", body: JSON.stringify({ text: "Go." }) }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/wav");
    const bad = createVoiceHandler({ speak: async () => null, cap: new CallCap({ dailyCalls: 10, minGapMs: 0 }), allowOrigin: "*" });
    expect((await bad(new Request("http://x/api/voice", { method: "POST", body: JSON.stringify({ text: "Go." }) }))).status).toBe(502);
  });
});
