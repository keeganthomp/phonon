import html from "../dist/index.html";
import { api, type Env } from "./api.ts";

export default {
  fetch(request: Request, env: Env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) return api(request, env);
    if (
      (path !== "/" && path !== "/index.html") ||
      !["GET", "HEAD"].includes(request.method)
    )
      return new Response(null, { status: 404 });
    return new Response(request.method === "HEAD" ? null : html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-cache",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
