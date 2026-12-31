// Loopback-only adapter for the same provider API used by the hosted studio.
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import type { ViteDevServer } from "vite";
import { api } from "./api.ts";

const hosts = ["localhost:5173", "127.0.0.1:5173"];
const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

export function localModels(server: ViteDevServer) {
  const env = { PHONON_SESSION_SECRET: randomBytes(32).toString("base64") };
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith("/api/")) return next();
    const { host = "", origin } = req.headers;
    if (
      !hosts.includes(host) ||
      origin !== "http://" + host ||
      !loopback.includes(req.socket.remoteAddress ?? "") ||
      req.method !== "POST"
    ) {
      res.writeHead(403).end();
      return;
    }
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers))
        if (value !== undefined) headers.set(name, String(value));
      headers.set("oai-authenticated-user-id", "local");
      const init: RequestInit & { duplex: "half" } = {
        headers,
        method: "POST",
        body: Readable.toWeb(req) as ReadableStream<Uint8Array<ArrayBuffer>>,
        duplex: "half",
      };
      const response = await api(
        new Request(new URL(req.url, origin), init),
        env,
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(400).end();
    }
  });
}
