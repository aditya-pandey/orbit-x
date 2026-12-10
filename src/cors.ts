// CORS: lets pages on other origins (like the demo site on port 3001) send
// events to /collect and ask /api/decide which offer to show. Browsers block
// cross-origin requests unless the server says "this origin is allowed".
// This is why a brand site can call Adobe's edge.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { currentSpaceOrNull } from "./db.ts";
import { anyOriginAllowed, originsFor } from "./spaces.ts";

// Each sandbox lists the websites allowed to call it (control.allowed_origins,
// set with npm run workspace -- origin). Once a request's key has picked its
// sandbox, only that sandbox's list counts; the preflight comes before the
// key is known, so it's allowed if any sandbox lists the origin.
function isAllowed(origin: string | undefined): origin is string {
  if (origin === undefined) return false;
  const space = currentSpaceOrNull();
  return space ? originsFor(space).includes(origin) : anyOriginAllowed(origin);
}

function addAllowOriginHeaders(request: FastifyRequest, reply: FastifyReply): void {
  // The answer depends on the Origin header, so caches must keep them apart.
  reply.header("Vary", "Origin");
  if (isAllowed(request.headers.origin)) {
    reply.header("Access-Control-Allow-Origin", request.headers.origin);
  }
}

export function registerCors(app: FastifyInstance): void {
  // Every /collect and /api/decide response tells the browser whether this
  // origin may read it. /api/decide is a plain GET, so it needs no preflight.
  app.addHook("onRequest", async (request, reply) => {
    if (request.url.startsWith("/collect") || request.url.startsWith("/api/decide")) {
      addAllowOriginHeaders(request, reply);
    }
  });

  // A JSON POST from another origin is "non-simple", so the browser first
  // asks permission with an OPTIONS request (the preflight).
  // (A batch sent as text/plain with ?k= is "simple" and needs no preflight;
  // one sent as JSON with the header does.)
  const preflight = async (request: FastifyRequest, reply: FastifyReply) => {
    if (isAllowed(request.headers.origin)) {
      reply.header("Access-Control-Allow-Methods", "POST");
      reply.header("Access-Control-Allow-Headers", "Content-Type, X-Orbit-Key");
      // Let the browser remember this answer for 10 minutes.
      reply.header("Access-Control-Max-Age", "600");
    }
    // Without the allow headers above, the browser blocks the real request.
    return reply.code(204).send();
  };
  app.options("/collect", preflight);
  app.options("/collect/batch", preflight);
}
