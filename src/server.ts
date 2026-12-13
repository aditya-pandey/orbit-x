// Entry point for the collector: creates the Fastify web server, wires up
// JSON parsing, errors and CORS, registers the API routes, and serves the
// files in public/ (the website and the console pages). Run: npm run dev

import path from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { registerJsonParser } from "./json-parser.ts";
import { registerErrorHandler } from "./errors.ts";
import { registerCors } from "./cors.ts";
import { bootstrapHash, bootstrapLogin, registerAuth, registerIdentity } from "./auth.ts";
import { bootstrapAdmin } from "./users.ts";
import { registerHardening } from "./hardening.ts";
import { collectRoutes } from "./routes/collect.ts";
import { eventsRoutes } from "./routes/events.ts";
import { rejectedRoutes } from "./routes/rejected.ts";
import { peopleRoutes } from "./routes/people.ts";
import { profilesRoutes } from "./routes/profiles.ts";
import { summaryRoutes } from "./routes/summary.ts";
import { reportsRoutes } from "./routes/reports.ts";
import { analysisRoutes } from "./routes/analysis.ts";
import { segmentsRoutes } from "./routes/segments.ts";
import { offersRoutes } from "./routes/offers.ts";
import { journeysRoutes } from "./routes/journeys.ts";
import { schemasRoutes } from "./routes/schemas.ts";
import { adminRoutes } from "./routes/admin.ts";
import { importsRoutes } from "./routes/imports.ts";
import { destinationsRoutes } from "./routes/destinations.ts";
import { startDestinationWorker } from "./destinations.ts";
import { setupRoutes } from "./routes/setup.ts";
import { exRoutes } from "./routes/ex.ts";
import { registerGuard } from "./ex/guard.ts";
import { registerAudit } from "./audit.ts";
import { refreshIfWaiting, scheduleProfileRefresh } from "./profiles.ts";
import { startJourneyEngine } from "./journeys.ts";
import { startRetention } from "./privacy.ts";
import { allSpaces, forEachSpace, listenForChanges } from "./spaces.ts";
import { registerSpaceRouting } from "./space-routing.ts";
import "./db.ts"; // loads .env and fails fast if DATABASE_URL is missing

const port = Number(process.env.PORT ?? 3000);
const publicDir = path.join(import.meta.dirname, "..", "public");

const app = Fastify({
  // Behind a host's proxy (Render), the visitor's real IP address arrives in
  // a header; trustProxy reads it, so rate limits apply per visitor.
  trustProxy: process.env.TRUST_PROXY === "true",
  // No request body may be bigger than 64 KB (/collect allows 16 KB).
  bodyLimit: 64 * 1024,
  // logger: true prints one JSON line per request, which is handy for learning.
  logger: true,
  ajv: {
    customOptions: {
      // Fastify's defaults would quietly turn 123 into "123" and drop unknown
      // fields. We want the schema to reject those instead.
      coerceTypes: false,
      removeAdditional: false,
    },
  },
});

// Order matters: the parser and error handler must exist before the routes
// are registered, so the routes inherit them.
registerJsonParser(app);
registerErrorHandler(app);
// Who's asking (a signed-in user, or the open local console), then
// each request's workspace sandbox (a write key, or the console's
// choice), so CORS can check that sandbox's own allowed websites.
registerIdentity(app);
registerSpaceRouting(app);
registerCors(app);
// Rate limits, security headers and /healthz, then the console login
// (every page and API except the public ones needs a session).
registerHardening(app);
registerAuth(app);
// Groups of 10 or more, never one person, on every console API.
registerGuard(app);
// Reports first finish a data refresh that is still waiting, so a page opened
// right after a signal counts it. Needed where the processor pauses between
// requests (Cloud Run billed per request, docs/gcp.md); harmless elsewhere.
const FRESH_READS = /^\/api\/(ex\/|reports\/|segments|journeys|summary|profiles)/;
app.addHook("preHandler", async (request) => {
  if (request.method !== "GET" || !request.space) return;
  if (FRESH_READS.test(request.url.split("?")[0] ?? "")) await refreshIfWaiting(request.log);
});
// Every change made through the console or its API, written to control.audit_log.
registerAudit(app);

// Serves public/ at the site root: "/" gives index.html, "/app.js" gives app.js.
await app.register(fastifyStatic, {
  root: publicDir,
  // The SDK is cached by browsers for 5 minutes: fixes to v1 reach every
  // site quickly, without each visitor fetching it on every page.
  setHeaders: (res, filePath) => {
    if (filePath.includes(`${path.sep}sdk${path.sep}`)) res.header("Cache-Control", "public, max-age=300");
  },
});
// The SDK: /sdk/v1/orbit.js (and /orbit.js alias).
app.get("/orbit.js", (_request, reply) => reply.sendFile("sdk/v1/orbit.js"));

// The orbit Experience console: one page per place under /app. Clean
// addresses (no .html) need their own routes.
const PAGES = ["journeys", "explore", "people", "friction", "pulse", "traffic", "signals", "graph", "profiles", "groups", "nudges", "loops", "trust", "method", "connect", "destinations", "design"];
app.get("/app", (_request, reply) => reply.sendFile("app/today.html"));
// Admin: workspaces, people and roles, the audit log, and your own password.
app.get("/app/admin", (_request, reply) => reply.sendFile("app/admin.html"));
for (const page of PAGES) {
  app.get(`/app/${page}`, (_request, reply) => reply.sendFile(`app/${page}.html`));
}

// Pages from before the console was organised around journeys.
const OLD_ADDRESSES: Record<string, string> = {
  "/app/cohorts": "/app/groups",
  "/app/actions": "/app/nudges",
};
for (const [oldPath, newPath] of Object.entries(OLD_ADDRESSES)) {
  app.get(oldPath, (request, reply) => {
    const query = request.url.includes("?") ? request.url.slice(request.url.indexOf("?")) : "";
    return reply.redirect(newPath + query);
  });
}

// Tells orbit.js where to send events when hosted on this origin.
app.get("/config.js", (_request, reply) => {
  reply.type("text/javascript").send('window.ORBIT_CONFIG = { endpoint: "/collect", decideEndpoint: "/api/decide" };\n');
});

await app.register(collectRoutes);
await app.register(eventsRoutes);
await app.register(rejectedRoutes);
await app.register(peopleRoutes);
await app.register(profilesRoutes);
await app.register(summaryRoutes);
await app.register(reportsRoutes);
await app.register(analysisRoutes);
await app.register(segmentsRoutes);
await app.register(offersRoutes);
await app.register(journeysRoutes);
await app.register(schemasRoutes);
await app.register(adminRoutes);
await app.register(setupRoutes);
await app.register(exRoutes);
await app.register(importsRoutes);
await app.register(destinationsRoutes);

try {
  // Loads every workspace sandbox and its event types, and keeps listening
  // for changes (new workspaces, new event types) from Postgres.
  await listenForChanges(app.log);
  // First start with users: the .env admin becomes the platform admin.
  await bootstrapAdmin(bootstrapLogin, bootstrapHash, app.log);
  if (allSpaces().length === 0) {
    app.log.warn('No workspaces yet: run npm run workspace -- create <slug> "<Name>" (see README).');
  }
  // 127.0.0.1 means only this machine can reach the server; a host such as
  // Render needs HOST=0.0.0.0 so the internet can reach it.
  await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });
  // Catch up once at start in every sandbox, in case events arrived while we were stopped.
  await forEachSpace(app.log, "profile refresh", async () => scheduleProfileRefresh(app.log));
  // Every 5 seconds, move journey runs that are due, in every sandbox (src/journeys.ts).
  startJourneyEngine(app.log);
  startDestinationWorker(app.log);
  // Every 6 hours, delete events older than each workspace's keep period (src/privacy.ts).
  startRetention(app.log);
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
