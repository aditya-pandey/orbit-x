// Proves the groups-only rule on real requests: person routes are refused,
// ids are stripped, small groups are blanked, and apps with a key still work.

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { runInSpace, type Space } from "../src/db.ts";
import { registerGuard } from "../src/ex/guard.ts";

const ANSWERS: Record<string, unknown> = {
  "/api/profiles": { profiles: [{ id: "104233" }] },
  "/api/profiles/:id": { profile: { id: "104233" } },
  "/api/profiles/:id/events": { events: [] },
  "/api/people": { people: [{ id: "104233" }] },
  "/api/segments/:id/members.csv": "personId\n104233",
  "/api/segments/:id": { segment: { id: "s", name: "Night shift", size: 7 }, members: [{ personId: "104233" }], recentExits: [{ personId: "104233" }] },
  "/api/journeys/:id": { tree: [{ here: 3, kind: "wait" }], recentRuns: [{ personId: "104233" }], activity: [{ personId: "104233" }], totals: { entered: 40, active: 12 } },
  "/api/events": { events: [
    { id: "e1", type: "task.completed", eventTime: "2026-12-10T09:41:37Z", ts: "2026-12-10T09:41:38Z", visitorId: "v", memberNumber: "104233", payload: { task: "apply_leave", clicks: 4, taskRunId: "r1" } },
    { id: "e2", type: "profile.updated", eventTime: null, ts: "2026-12-10T09:41:38Z", memberNumber: "104233", payload: { persona: "manager" } },
  ] },
  "/api/rejected": { rejected: [{ reason: "unknown type", rawBody: "{\"employee\":\"104233\"}" }] },
  "/api/summary": { events: 73, profiles: 3, members: 3, browsers: 12 },
  "/api/decide": { offer: { name: "For managers" } },
};

function appWith(individualAccess: boolean, role: "admin" | null = "admin") {
  const space = { sandbox: "prod", settings: { features: { individualAccess } } } as unknown as Space;
  const app = Fastify();
  app.decorateRequest("role", null);
  app.addHook("onRequest", (request, _reply, done) => { request.role = role; runInSpace(space, done); });
  registerGuard(app);
  for (const [path, body] of Object.entries(ANSWERS)) app.get(path, async () => body);
  return app;
}

test("routes about one person are refused", async () => {
  const app = appWith(false);
  for (const url of ["/api/profiles", "/api/profiles/104233", "/api/profiles/104233/events", "/api/people", "/api/people?limit=1", "/api/segments/s/members.csv", "/api/decide?visitorId=v"]) {
    const answer = await app.inject(url);
    assert.equal(answer.statusCode, 403, url);
    assert.equal(answer.json().error.code, "GROUPS_ONLY");
  }
});

test("no employee id survives in any other answer", async () => {
  const app = appWith(false);
  for (const url of ["/api/segments/s", "/api/journeys/j", "/api/events", "/api/rejected"]) {
    const answer = await app.inject(url);
    assert.equal(answer.statusCode, 200, url);
    assert.ok(!answer.body.includes("104233"), url);
  }
});

test("small groups are blanked and live signals are blurred to the minute", async () => {
  const app = appWith(false);
  assert.deepEqual((await app.inject("/api/segments/s")).json().segment, { id: "s", name: "Night shift", size: null, tooSmall: true });
  const { events } = (await app.inject("/api/events")).json();
  assert.equal(events[0].eventTime, "2026-12-10T09:41:00.000Z");
  assert.deepEqual(events[0].payload, { task: "apply_leave", clicks: 4 });
  assert.deepEqual(events[1].payload, {});
});

test("headline counts hide a handful of people but keep the signals", async () => {
  assert.deepEqual((await appWith(false).inject("/api/summary")).json(), { events: 73, profiles: null, members: null, browsers: 12 });
});

test("an app with its own key still gets its nudge", async () => {
  // Requests with a write key carry no console role.
  assert.equal((await appWith(false, null).inject("/api/decide?visitorId=v")).statusCode, 200);
});

test("only a workspace with individual access switched on sees records", async () => {
  assert.equal((await appWith(true).inject("/api/profiles/104233")).statusCode, 200);
});
