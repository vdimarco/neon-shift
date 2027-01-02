/**
 * Serverless entry for the radio voice (Vercel-style web handler).
 * Needs GEMINI_API_KEY; without it every call fails and the game uses the browser's speech.
 */
import { voiceHandlerFromEnv } from "../server/voiceCore.js";

let handler: ((req: Request) => Promise<Response>) | undefined;
const get = () => (handler ??= voiceHandlerFromEnv(process.env));

export function POST(request: Request): Promise<Response> {
  return get()(request);
}

export function OPTIONS(request: Request): Promise<Response> {
  return get()(request);
}
