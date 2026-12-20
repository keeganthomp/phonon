// Loopback-only adapter for the same provider API used by the hosted studio.
import { randomBytes } from "node:crypto";
import { api } from "./api.mjs";

export function localModels(server) {
  const env = { PHONON_SESSION_SECRET: randomBytes(32).toString("base64") };
  server.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith("/api/")) return next();
    const host = req.headers.host;
    if (
      !["localhost:5173", "127.0.0.1:5173"].includes(host) ||
      req.headers.origin !== "http://" + host ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        req.socket.remoteAddress,
      ) ||
      req.method !== "POST"
    ) {
      res.writeHead(403).end();
      return;
    }
    try {
      const request = new Request(new URL(req.url, req.headers.origin), {
        headers: { ...req.headers, "oai-authenticated-user-id": "local" },
        method: "POST",
        body: req,
        duplex: "half",
      });
      const response = await api(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(400).end();
    }
  });
}
