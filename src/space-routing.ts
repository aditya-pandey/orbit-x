// Gives every request its space (one sandbox of one workspace) before
// anything else runs, so every query in it runs in that sandbox (db.ts).
//
// How a request finds its space:
//   1. A write key: the X-Orbit-Key header, or ?k= on /api/decide (a plain
//      GET with no custom header, so browsers send it without a preflight).
//      The key decides the space; nothing else can override it.
//   2. Otherwise, only for someone signed in to the console, and only among
//      the workspaces they may open (all, for a platform admin): the one they
//      chose (the orbit_space cookie, or an X-Orbit-Space header for
//      scripts), else the first they may open. Their role there is kept on
//      the request (request.role) for the permission checks.
//   3. Otherwise none: routes that need data answer 401.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { runInSpace, type Space } from "./db.ts";
import { findSpace, findSpaceByKey, allSpaces } from "./spaces.ts";
import type { Who } from "./auth.ts";
import { roleIn } from "./users.ts";

const COOKIE = "orbit_space";
const KEYED_ROUTES = new Set(["/collect", "/collect/batch", "/collect/server", "/api/decide", "/api/experiment"]);

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function keyOf(request: FastifyRequest, path: string): string | undefined {
  const header = request.headers["x-orbit-key"];
  if (typeof header === "string" && header) return header;
  if (path === "/api/decide" || path === "/collect/batch") {
    const k = (request.query as Record<string, unknown> | undefined)?.k;
    if (typeof k === "string" && k) return k;
  }
  return undefined;
}

// The sandboxes this person may open: every one for a platform admin (and the
// open local console); otherwise those of workspaces they're a member of.
export function spacesFor(who: Who): Space[] {
  if (who.platformAdmin || !who.user) return allSpaces();
  const user = who.user;
  return allSpaces().filter((s) => roleIn(user, s) !== null);
}

function roleFor(who: Who, space: Space) {
  return who.user ? roleIn(who.user, space) : "admin";
}

declare module "fastify" {
  interface FastifyRequest {
    space: Space | null;
  }
}

export function registerSpaceRouting(app: FastifyInstance): void {
  // Kept on the request too, for the audit log (written after the response).
  app.decorateRequest("space", null);
  // Callback style on purpose: done() is called inside runInSpace, so the
  // space travels with the request through every later hook and the handler.
  app.addHook("onRequest", (request, _reply, done) => {
    const path = request.url.split("?")[0] ?? "";
    if (KEYED_ROUTES.has(path)) {
      const found = findSpaceByKey(keyOf(request, path));
      if (found) {
        request.space = found.space;
        return runInSpace(found.space, done);
      }
      // No key, or a key nobody knows: a signed-in console user may still use
      // /api/decide and /api/experiment (Decide's simulator); /collect never.
      if (path.startsWith("/collect")) return done();
    }
    const who = request.who;
    if (!who) return done();
    const mine = spacesFor(who);
    const header = request.headers["x-orbit-space"];
    const wanted = findSpace(typeof header === "string" ? header : readCookie(request, COOKIE));
    const chosen = (wanted && mine.includes(wanted) ? wanted : undefined) ?? mine.find((s) => s.sandbox === "prod") ?? mine[0];
    if (!chosen) return done();
    request.role = roleFor(who, chosen);
    request.space = chosen;
    return runInSpace(chosen, done);
  });

  // Switch the console's workspace: /app/switch?space=club/dev
  app.get<{ Querystring: { space?: string; next?: string } }>("/app/switch", (request, reply) => {
    const space = findSpace(request.query.space);
    if (!space || !request.who || !spacesFor(request.who).includes(space)) return reply.redirect("/app");
    const ref = `${space.workspaceSlug}/${space.sandbox}`;
    reply.header("Set-Cookie", `${COOKIE}=${encodeURIComponent(ref)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}`);
    const next = request.query.next ?? "/app";
    return reply.redirect(next.startsWith("/app") ? next : "/app");
  });

  // The workspaces and sandboxes this person may open, for the switcher.
  app.get("/api/spaces", async (request) => {
    const who = request.who!;
    return {
      spaces: spacesFor(who).map((s) => ({ ref: `${s.workspaceSlug}/${s.sandbox}`, workspace: s.workspaceName, slug: s.workspaceSlug, sandbox: s.sandbox, role: roleFor(who, s) })),
    };
  });
}
