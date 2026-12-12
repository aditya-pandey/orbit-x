// Protection for running on the internet: rate limits on the public
// endpoints, security headers, and a health check for the host.
// No new packages: a small in-memory limiter is enough for one server.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { controlPool } from "./db.ts";

// ---------- Rate limits ----------

// Requests allowed per minute from one IP address, per endpoint. A real
// visitor sends a few events a minute; a script flooding us gets 429.
const LIMITS: Record<string, number> = {
  "POST /collect": Number(process.env.RATE_LIMIT_COLLECT ?? 120),
  // A batch carries up to 50 events, so fewer requests are needed.
  "POST /collect/batch": Number(process.env.RATE_LIMIT_COLLECT ?? 120),
  "GET /api/decide": Number(process.env.RATE_LIMIT_DECIDE ?? 60),
  "POST /api/login": 20,
};
const WINDOW_MS = 60_000;
const counters = new Map<string, { count: number; resetAt: number }>();

// Forget old counters every minute, so the map can't grow for ever.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of counters) if (entry.resetAt <= now) counters.delete(key);
}, WINDOW_MS).unref();

// ---------- Security headers ----------

// For the console pages: only our own files may load, the page can't be
// put inside another site's frame (clickjacking), and nothing inline runs.
const CONSOLE_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data:",
  "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
].join("; ");

export function registerHardening(app: FastifyInstance): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    const limit = LIMITS[`${request.method} ${path}`];
    if (!limit) return;
    const key = `${request.method} ${path} ${request.ip}`;
    const now = Date.now();
    const entry = counters.get(key);
    if (!entry || entry.resetAt <= now) {
      counters.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return;
    }
    entry.count += 1;
    if (entry.count > limit) {
      return reply
        .code(429)
        .header("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)))
        .send({ error: { code: "RATE_LIMITED", message: "too many requests; slow down" } });
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    if (process.env.COOKIE_SECURE === "true") {
      // Tells browsers to use HTTPS for this site from now on.
      reply.header("Strict-Transport-Security", "max-age=31536000");
    }
    const type = String(reply.getHeader("content-type") ?? "");
    if (request.url.startsWith("/app") && type.includes("text/html")) {
      reply.header("Content-Security-Policy", CONSOLE_CSP);
      reply.header("X-Frame-Options", "DENY");
    }
    return payload;
  });

  // For the host and uptime monitors: is the server up, and can it reach the
  // database? Public, and says nothing about the data. Two addresses:
  // Google Cloud Run keeps paths ending in "z" for itself, so /healthz never
  // reaches the server there; /health does, everywhere. Render uses /healthz.
  const health = async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      await controlPool.query("SELECT 1");
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  };
  app.get("/healthz", health);
  app.get("/health", health);
}
