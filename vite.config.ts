import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";

/**
 * With DISPATCH_DEV=1, `npm run dev` also serves the AI dispatcher at
 * /api/dispatch, so the whole loop runs on one machine. Start the game with
 * VITE_DISPATCH_URL=/api/dispatch to use it.
 */
function devDispatcher(): Plugin {
  return {
    name: "night-shift-dev-dispatcher",
    apply: "serve",
    async configureServer(server) {
      if (process.env.DISPATCH_DEV !== "1") return;
      const { handlerFromEnv } = await import("./server/dispatchCore");
      const handle = handlerFromEnv(process.env);
      server.middlewares.use("/api/dispatch", async (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const request = new Request(`http://localhost${req.url ?? ""}`, {
          method: req.method,
          headers: { "content-type": "application/json", "x-forwarded-for": req.socket.remoteAddress ?? "local" },
          body: req.method === "POST" ? Buffer.concat(chunks).toString("utf8") : undefined,
        });
        const response = await handle(request);
        res.statusCode = response.status;
        response.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(await response.text());
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [devDispatcher()],
  build: { target: "es2022", chunkSizeWarningLimit: 1200 },
  test: { environment: "node" },
} as any);
