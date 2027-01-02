/**
 * Serverless entry for the AI dispatcher (Vercel-style web handler).
 * Settings come from environment variables; see the README.
 */
import { handlerFromEnv } from "../server/dispatchCore.js";

let handler: ((req: Request) => Promise<Response>) | undefined;
const get = () => (handler ??= handlerFromEnv(process.env));

export function POST(request: Request): Promise<Response> {
  return get()(request);
}

export function OPTIONS(request: Request): Promise<Response> {
  return get()(request);
}
