/**
 * The radio voice, server side. The game posts one radio line and who says
 * it; this asks Gemini's speech model to read it in character and returns a
 * WAV file. The key stays on the server and calls are capped. Any failure
 * returns an error code, and the game then reads the line with the
 * browser's own speech, so a player never waits on it.
 */
import { CallCap, GEMINI_API } from "./dispatchCore.js";

export const DEFAULT_VOICE_MODEL = "gemini-3.8-flash-tts";
const MAX_TEXT = 240;

export type Speaker = "desk" | "field";

/** Who says it, and how. Urgency runs from 0 (calm) to 1 (full chase). */
export function voiceFor(speaker: Speaker, urgency: number): { voice: string; style: string } {
  const hot = urgency > 0.6 ? "breathless and urgent, mid-chase, " : urgency > 0.25 ? "tense and quick, " : "";
  return speaker === "desk"
    ? { voice: "Kore", style: `a police dispatcher on a night shift radio, ${hot}clipped, steady and professional, slight weariness` }
    : { voice: "Algenib", style: `a police officer keying a car radio, ${hot}gruff, terse and real, talking over engine noise` };
}

export interface VoiceRequest {
  text: string;
  speaker: Speaker;
  urgency: number;
}

export function readVoiceRequest(raw: unknown): VoiceRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.text !== "string") return null;
  const text = r.text.replace(/\s+/g, " ").trim();
  if (!text || text.length > MAX_TEXT) return null;
  const speaker: Speaker = r.speaker === "field" ? "field" : "desk";
  const urgency = typeof r.urgency === "number" && Number.isFinite(r.urgency) ? Math.max(0, Math.min(1, r.urgency)) : 0;
  return { text, speaker, urgency };
}

/** A WAV header around 16-bit mono PCM. */
export function wavFromPcm(pcm: Uint8Array, rate = 24000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

export type Speak = (req: VoiceRequest) => Promise<Uint8Array | null>;

/** Read the line with Gemini's speech model. Returns WAV bytes. */
export function geminiSpeaker(apiKey: string, model: string, fetchFn: typeof fetch = fetch): Speak {
  return async ({ text, speaker, urgency }) => {
    const { voice, style } = voiceFor(speaker, urgency);
    const res = await fetchFn(`${GEMINI_API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text, speech_metadata: { style } }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { voice, prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
      signal: AbortSignal.timeout(9_000),
    });
    if (!res.ok) throw new Error(`gemini ${res.status}`);
    const body = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>;
    };
    const part = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
    if (!part?.data) return null;
    const bytes = Uint8Array.from(Buffer.from(part.data, "base64"));
    // A WAV already has its RIFF header; raw PCM needs one.
    const isWav = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF";
    if (isWav) return bytes;
    const rate = Number(/rate=(\d+)/.exec(part.mimeType ?? "")?.[1]) || 24000;
    return wavFromPcm(bytes, rate);
  };
}

export function createVoiceHandler(opts: { speak: Speak; cap: CallCap; allowOrigin: string; log?: (m: string) => void }) {
  const cors = {
    "access-control-allow-origin": opts.allowOrigin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });
  const log = opts.log ?? (() => {});
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json(405, { error: "method" });
    const text = await request.text();
    if (text.length > 2_000) return json(413, { error: "too-large" });
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return json(400, { error: "bad-json" });
    }
    const req = readVoiceRequest(raw);
    if (!req) return json(400, { error: "bad-request" });
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
    const capped = opts.cap.take(ip);
    if (capped) return json(429, { error: capped });
    try {
      const wav = await opts.speak(req);
      if (!wav) return json(502, { error: "no-audio" });
      return new Response(new Blob([wav as BlobPart]), { status: 200, headers: { ...cors, "content-type": "audio/wav", "cache-control": "public, max-age=86400" } });
    } catch (err) {
      log(`voice failed: ${(err as Error).message}`);
      return json(502, { error: "voice" });
    }
  };
}

export function voiceHandlerFromEnv(env: Record<string, string | undefined>): (req: Request) => Promise<Response> {
  const key = env.GEMINI_API_KEY;
  const speak: Speak = key ? geminiSpeaker(key, env.VOICE_MODEL || DEFAULT_VOICE_MODEL) : async () => null;
  return createVoiceHandler({
    speak,
    cap: new CallCap({ dailyCalls: Number(env.VOICE_DAILY_CALLS) || 3000, minGapMs: Number(env.VOICE_MIN_GAP_MS) || 700 }),
    allowOrigin: env.DISPATCH_ALLOW_ORIGIN || "*",
    log: (m) => console.warn(`[voice] ${m}`),
  });
}
