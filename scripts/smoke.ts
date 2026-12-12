// End-to-end check of the running collector, from storing events to
// saved profiles. Each check prints PASS or
// FAIL; the script exits non-zero if any fails. Needs the server running
// (npm run dev) before you run: npm run smoke

import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { toCsv } from "../src/csv.ts";
import { createClient, type Notice } from "../packages/sdk/src/index.ts";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const baseUrl = `http://localhost:${process.env.PORT ?? 3000}`;
const siteOrigin = `http://localhost:${process.env.SITE_PORT ?? 3001}`;

// Smoke runs in its own workspace, never in a real one (create it once with
// npm run workspace -- create smoke "Smoke tests" --keep-starter --dev-keys
// --allow-test --origin http://localhost:3001 --conversion booking.button_clicked
// --conversion-label Bookings --time-zone Asia/Kolkata).
const SMOKE_SPACE = process.env.SMOKE_SPACE ?? "smoke/prod";
const SMOKE_WEB_KEY = process.env.SMOKE_WEB_KEY ?? "orbit_smoke_prod_web";

// The console APIs need a signed-in session. The smoke test signs in once
// (with SMOKE_ADMIN_PASSWORD from .env, local only) and then sends the
// session cookie with every request to the server, plus the smoke
// workspace (X-Orbit-Space) and, for events and decisions, the smoke site's
// write key unless a check sets its own. realFetch is kept for the checks
// that must look like a stranger.
const realFetch = globalThis.fetch;
let sessionCookie = "";
globalThis.fetch = (input, init = {}) => {
  const url = String(input);
  if (!url.startsWith(baseUrl)) return realFetch(input, init);
  const headers = new Headers(init.headers);
  if (sessionCookie) headers.set("cookie", sessionCookie);
  if (!headers.has("x-orbit-space")) headers.set("x-orbit-space", SMOKE_SPACE);
  const path = url.slice(baseUrl.length);
  if ((path.startsWith("/collect") || path.startsWith("/api/decide")) && !headers.has("x-orbit-key")) {
    headers.set("x-orbit-key", SMOKE_WEB_KEY);
  }
  return realFetch(input, { ...init, headers });
};

async function signIn(): Promise<void> {
  const session = (await (await realFetch(`${baseUrl}/api/session`)).json()) as { authRequired?: boolean };
  if (!session.authRequired) return;
  const password = process.env.SMOKE_ADMIN_PASSWORD;
  if (!password) throw new Error("the console has a login: set SMOKE_ADMIN_PASSWORD in .env (local only)");
  const response = await realFetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: process.env.ADMIN_USER ?? "admin", password }),
  });
  if (!response.ok) throw new Error(`could not sign in (HTTP ${response.status})`);
  sessionCookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

type Reply = { status: number; body: Record<string, unknown>; headers: Headers };

async function post(path: string, body: string, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
  // A rate-limited event was never stored, so every check after it would be
  // wrong for a confusing reason. Stop with the real one instead.
  if (response.status === 429) {
    throw new Error(`rate limited on ${path}: raise RATE_LIMIT_COLLECT in your local .env (a smoke run sends ~100 events)`);
  }
  return { status: response.status, body: await response.json(), headers: response.headers };
}

async function getJson(path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}${path}`);
  return response.json();
}

function makeEvent(marker: string, eventId = randomUUID()) {
  const now = new Date().toISOString();
  return { eventId, visitorId: randomUUID(), type: "smoke.test", timestamp: now, sentAt: now, payload: { marker } };
}

// Posts an event that happened offsetMs from now (negative = in the past).
async function postAt(visitorId: string, type: string, payload: object, offsetMs: number): Promise<string> {
  const now = Date.now();
  const eventId = randomUUID();
  await post("/collect", JSON.stringify({
    eventId, visitorId, type, payload,
    timestamp: new Date(now + offsetMs).toISOString(),
    sentAt: new Date(now).toISOString(),
  }));
  return eventId;
}

// A fresh test customer ID for each check. PF-9 at the start makes it test
// traffic; the random part means a check never reuses a person an earlier
// run left in an audience (only 1,000 PF-9xxx member numbers exist).
function testCustomer(): string {
  return `TEST-smoke-${randomUUID().slice(0, 8)}`;
}

function errorCode(reply: Reply): unknown {
  const error = reply.body.error as { code?: string } | undefined;
  return error?.code;
}

let failures = 0;
function check(name: string, ok: boolean, detail: unknown): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}

// Phase 2. Offsets are minutes in the past, so every event has a clear order.
async function checkIdentity(marker: string): Promise<void> {
  // PF-9xxx is kept for smoke tests. Two different numbers per run.
  const digits = Math.floor(Math.random() * 998);
  const memberA = `PF-9${String(digits).padStart(3, "0")}`;
  const memberB = `PF-9${String(digits + 1).padStart(3, "0")}`;
  const [browser1, browser2, shared, stranger] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const minute = 60_000;

  const beforeSignIn = await postAt(browser1, "smoke.test", { marker }, -10 * minute);
  await postAt(browser1, "member.signed_in", { memberNumber: memberA }, -9 * minute);
  await postAt(browser2, "member.signed_in", { memberNumber: memberA }, -8 * minute);
  await postAt(shared, "member.signed_in", { memberNumber: memberA }, -7 * minute);
  const sharedA = await postAt(shared, "smoke.test", { marker }, -6 * minute);
  await postAt(shared, "member.signed_in", { memberNumber: memberB }, -5 * minute);
  const sharedB = await postAt(shared, "smoke.test", { marker }, -4 * minute);
  const unknown = await postAt(stranger, "smoke.test", { marker }, -3 * minute);

  const events = (await getJson("/api/events?limit=100")).events as { eventId: string; memberNumber: string | null }[];
  const memberOf = (eventId: string) => events.find((row) => row.eventId === eventId)?.memberNumber;
  const people = (await getJson("/api/people?limit=100&traffic=test")).people as { memberNumber: string | null; visitorIds: string[] }[];
  const personA = people.find((person) => person.memberNumber === memberA);

  const joined = [browser1, browser2].every((id) => personA?.visitorIds.includes(id));
  check("two browsers, one member: one person", joined, personA);
  check("event before sign-in belongs to the member", memberOf(beforeSignIn) === memberA, memberOf(beforeSignIn));
  check("shared browser: first member keeps their event", memberOf(sharedA) === memberA, memberOf(sharedA));
  check("shared browser: second member gets later event", memberOf(sharedB) === memberB, memberOf(sharedB));
  check("never signed in: person is unknown", memberOf(unknown) === null, memberOf(unknown));

  const badNumber = await post("/collect", JSON.stringify({ ...makeEvent(marker), type: "member.signed_in", payload: { memberNumber: "1042" } }));
  check("bad member number answers 400 INVALID_PAYLOAD", badNumber.status === 400 && errorCode(badNumber) === "INVALID_PAYLOAD", badNumber);
}

type Profile = {
  id: string;
  memberNumber: string | null;
  visitorIds: string[];
  sourcesUsed?: string[];
  eventCount?: number;
  attributes?: Record<string, string>;
  refreshedAt: string;
};
type Lookup = { status: number; profile?: Profile };

async function lookup(id: string): Promise<Lookup> {
  const response = await fetch(`${baseUrl}/api/profiles/${encodeURIComponent(id)}`);
  const body = (await response.json()) as { profile?: Profile };
  return { status: response.status, profile: body.profile };
}

// Profiles are rebuilt about 2 s after new events, or at once when a report
// is read first (server.ts), so wait (up to 8 s) for a rebuild that started
// after `since`, then return the looked-up profile. refreshedAt comes from
// the database's clock and `since` from this machine's; they can differ by a
// few milliseconds (Postgres in Docker), so the first look waits half a second.
async function lookupAfterRebuild(id: string, since: Date): Promise<Profile | undefined> {
  const deadline = Date.now() + 8000;
  await new Promise((resolve) => setTimeout(resolve, 500));
  while (Date.now() < deadline) {
    const found = await lookup(id);
    if (found.profile && new Date(found.profile.refreshedAt) >= since) return found.profile;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return undefined;
}

// Phase 3. Uses its own member number and browsers, separate from checkIdentity.
async function checkProfiles(): Promise<void> {
  const member = testCustomer();
  const [browserA, browserB, anon] = [randomUUID(), randomUUID(), randomUUID()];
  const minute = 60_000;

  await postAt(browserA, "user.identified", { customerId: member }, -20 * minute);
  await postAt(browserB, "user.identified", { customerId: member }, -19 * minute);
  await postAt(browserA, "profile.updated", { tier: "bronze" }, -10 * minute);
  await postAt(browserB, "profile.updated", { tier: "gold" }, -5 * minute);
  // Happened before the "gold" update but arrives after it: must not win.
  await postAt(browserA, "profile.updated", { tier: "silver" }, -8 * minute);
  await postAt(anon, "booking.button_clicked", { page: "/", label: "smoke" }, -30 * minute);
  const firstBatch = new Date();

  const profile = await lookupAfterRebuild(member, firstBatch);
  const both = [browserA, browserB].every((id) => profile?.visitorIds.includes(id));
  check("profile has both browsers of the member", both, profile);
  check("newest attribute by event time wins, not latest arrival", profile?.attributes?.tier === "gold", profile?.attributes);
  check("profile exposes sourcesUsed and eventCount", Array.isArray(profile?.sourcesUsed) && (profile?.eventCount ?? 0) >= 5, profile);

  const byShortId = await lookup(browserA.slice(0, 8));
  check("lookup by short visitor ID finds the member", byShortId.profile?.memberNumber === member, byShortId);

  const anonBefore = await lookup(anon);
  check("unknown visitor gets its own profile", anonBefore.profile?.id === anon && anonBefore.profile.memberNumber === null, anonBefore);

  await postAt(anon, "user.identified", { customerId: member }, -1 * minute);
  const secondBatch = new Date();
  const folded = await lookupAfterRebuild(anon, secondBatch);
  check("unknown profile folds into the member after sign-in", folded?.memberNumber === member && folded.visitorIds.includes(anon), folded);

  const timeline = (await getJson(`/api/profiles/${browserB}/events?limit=100`)) as { personId?: string; events?: { type: string; visitorId: string; payload: { tier?: string } }[] };
  const tiers = (timeline.events ?? [])
    .filter((e) => e.type === "profile.updated" && (e.visitorId === browserA || e.visitorId === browserB))
    .map((e) => e.payload.tier);
  check("person timeline lists their events, newest first", timeline.personId === member && tiers.join(",") === "gold,silver,bronze", { personId: timeline.personId, tiers });

  const summary = await getJson("/api/summary");
  const numbers = ["events", "rejected", "profiles", "members"].every((key) => typeof summary[key] === "number");
  // The smoke workspace holds only test people, so count them too.
  check("summary gives headline numbers", numbers && (summary.profiles as number) + (summary.testProfiles as number) >= 1, summary);

  const missing = await lookup(`PF-9-missing-${randomUUID().slice(0, 8)}`) // never created, so always missing;
  check("lookup of unknown member answers 404", missing.status === 404, missing);
  const badId = await lookup("hello world!"); // a space and "!" are never part of an ID
  check("lookup of a bad ID answers 400", badId.status === 400, badId);

  const badBooking = await post("/collect", JSON.stringify({ ...makeEvent("x"), type: "booking.button_clicked", payload: { page: "/" } }));
  check("invalid payload answers 400 INVALID_PAYLOAD", badBooking.status === 400 && errorCode(badBooking) === "INVALID_PAYLOAD", badBooking);
}

// Phase 4. A known story on one random day in the past, sent as test traffic
// (PF-9xxx members), so it never shows in real reports. Every number below
// is worked out by hand from the story.
type Metrics = { events: number; visitors: number; people: number; bookings: number };
type TrendReport = { rows: ({ bucket: string } & Metrics)[]; totals: Metrics };

// Sends an event that happened at an exact moment (sentAt is now, so the
// server's clock correction keeps that moment).
async function postOn(visitorId: string, type: string, payload: object, happenedAt: Date): Promise<void> {
  await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId, type, payload,
    timestamp: happenedAt.toISOString(),
    sentAt: new Date().toISOString(),
  }));
}

async function report<T>(path: string): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}/api/reports/${path}`);
  return { status: response.status, body: (await response.json()) as T };
}

async function checkReports(): Promise<void> {
  const base = Math.floor(Math.random() * 900);
  const [m1, m2, m3] = [0, 1, 2].map((n) => `PF-9${String(base + n).padStart(3, "0")}`);
  const [browserA, browserB, shared] = [randomUUID(), randomUUID(), randomUUID()];
  // A random day in 2001-2009. Events start at 12:02 UTC = 17:32 in Kolkata.
  // Never exactly on the hour: the database's clock (in Docker) can be a few
  // ms behind this machine's, which could tip an 18:00:00 event into 17:59.
  const day = new Date(Date.UTC(2001 + Math.floor(Math.random() * 9), Math.floor(Math.random() * 12), 1 + Math.floor(Math.random() * 28)));
  const date = day.toISOString().slice(0, 10);
  const at = (minutes: number, ms = 0) => new Date(day.getTime() + 12 * 3_600_000 + (minutes + 2) * 60_000 + ms);
  const click = { page: "/", label: "smoke" };

  // Browser A: a double-click, then signs in as m1.
  await postOn(browserA, "booking.button_clicked", click, at(0));
  await postOn(browserA, "booking.button_clicked", click, at(0, 500));
  await postOn(browserA, "member.signed_in", { memberNumber: m1 }, at(5));
  // Browser B: the same member m1 on a second browser.
  await postOn(browserB, "member.signed_in", { memberNumber: m1 }, at(20));
  await postOn(browserB, "booking.button_clicked", click, at(21));
  // A shared browser: m2, then m3.
  await postOn(shared, "member.signed_in", { memberNumber: m2 }, at(30));
  await postOn(shared, "booking.button_clicked", click, at(31));
  await postOn(shared, "member.signed_in", { memberNumber: m3 }, at(40));
  await postOn(shared, "booking.button_clicked", click, at(41));

  const range = `from=${date}&to=${date}`;
  const daily = await report<TrendReport>(`trend?${range}&traffic=test`);
  const totals = daily.body.totals;
  check("report counts the story: 8 events, 3 visitors, 3 people", totals?.events === 8 && totals.visitors === 3 && totals.people === 3, totals);
  check("double-click counts as one booking (4, not 5)", totals?.bookings === 4, totals);

  const hourly = await report<TrendReport>(`trend?${range}&traffic=test&granularity=hour`);
  const busy = hourly.body.rows?.filter((row) => row.events > 0).map((row) => `${row.bucket.slice(11)}=${row.events}`);
  check("hours are in Kolkata time (17:00=4, 18:00=4)", hourly.body.rows?.length === 24 && busy?.join(",") === "17:00=4,18:00=4", busy);

  const real = await report<TrendReport>(`trend?${range}`);
  check("test traffic is left out of real reports", real.body.totals?.events === 0, real.body.totals);

  const byType = await report<{ rows: ({ value: string } & Metrics)[] }>(`breakdown?${range}&traffic=test&dimension=type`);
  const counts = Object.fromEntries((byType.body.rows ?? []).map((row) => [row.value, row.events]));
  check("breakdown by type: 4 clicks, 4 sign-ins", counts["booking.button_clicked"] === 4 && counts["member.signed_in"] === 4, counts);

  // All 3 people were active, identified, and reached primary conversion.
  const funnel = await report<{ steps: { people: number }[] }>(`funnel?${range}&traffic=test`);
  const steps = funnel.body.steps?.map((step) => step.people).join(",");
  check("funnel in order: 3,3,3", steps === "3,3,3", steps);

  const badDate = await report(`trend?from=2026-13-01`);
  check("impossible date answers 400", badDate.status === 400, badDate);
  const badDimension = await report(`breakdown?dimension=price`);
  check("unknown dimension answers 400", badDimension.status === 400, badDimension);
}

// Phase 5. A test member (PF-9xxx) enters two starter segments, then leaves
// one when an attribute changes. Cohorts are evaluated after each
// profile rebuild, so each check waits (up to 10 s) for the answer.
type Stay = { name: string; enteredAt: string; exitedAt: string | null };

async function segmentsOf(personId: string): Promise<Stay[]> {
  const body = (await getJson(`/api/profiles/${encodeURIComponent(personId)}`)) as { segments?: Stay[] };
  return body.segments ?? [];
}

async function waitFor(test: () => Promise<boolean>, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

async function checkSegments(): Promise<void> {
  const tag = randomUUID().slice(0, 6);
  const segName = `Smoke Site ${tag}`;
  const created = await api("POST", "/api/segments", {
    name: segName,
    description: "Temporary smoke attribute cohort",
    rule: { all: [{ kind: "attribute_equals", key: "locationId", value: `plant_${tag}` }] },
  });
  const segId = (created.body.segment as { id: string } | undefined)?.id ?? "";

  const member = testCustomer();
  const browser = randomUUID();
  const minute = 60_000;
  const click = { page: "/", label: "smoke" };
  const isIn = (stays: Stay[], name: string) => stays.some((s) => s.name === name && s.exitedAt === null);
  const hasLeft = (stays: Stay[], name: string) => stays.some((s) => s.name === name && s.exitedAt !== null);

  await postAt(browser, "user.identified", { customerId: member }, -20 * minute);
  for (const offset of [-10, -9, -8]) await postAt(browser, "booking.button_clicked", click, offset * minute);
  await postAt(browser, "profile.updated", { locationId: `plant_${tag}` }, -5 * minute);

  const entered = await waitFor(async () => {
    const stays = await segmentsOf(member);
    return isIn(stays, "Keen bookers") && isIn(stays, segName);
  });
  check("3 clicks + locationId: enters Keen bookers and attribute cohort", entered, await segmentsOf(member));

  await postAt(browser, "profile.updated", { locationId: "plant_other" }, -1 * minute);
  const left = await waitFor(async () => {
    const stays = await segmentsOf(member);
    return hasLeft(stays, segName) && !isIn(stays, segName) && isIn(stays, "Keen bookers");
  });
  check("changing locationId: leaves attribute cohort, stays in Keen bookers", left, await segmentsOf(member));

  const real = (await getJson("/api/segments")).segments as { name: string; size: number }[];
  const test = (await getJson("/api/segments?traffic=test")).segments as { name: string; size: number }[];
  const keenTest = test.find((s) => s.name === "Keen bookers")?.size ?? 0;
  check("segment sizes: test people counted apart from real ones", real.every((s) => typeof s.size === "number") && keenTest >= 1, { real, keenTest });

  const preview = await post("/api/segments/preview", JSON.stringify({ rule: { all: [{ kind: "source_used", sourceId: "smoke-prod-web" }] } }));
  check("preview counts without saving (source_used)", preview.status === 200 && typeof preview.body.people === "number" && preview.body.ruleText === 'People who used app "smoke-prod-web"', preview.body);

  const badRule = await post("/api/segments/preview", JSON.stringify({ rule: { all: [{ kind: "source_used", sourceId: "BAD SOURCE!" }] } }));
  check("bad rule answers 400 INVALID_SEGMENT", badRule.status === 400 && errorCode(badRule) === "INVALID_SEGMENT", badRule.status);

  const takenName = await post("/api/segments", JSON.stringify({ name: "Keen bookers", rule: { all: [{ kind: "member_status", value: "known" }] } }));
  check("duplicate segment name answers 409", takenName.status === 409 && errorCode(takenName) === "SEGMENT_NAME_TAKEN", takenName.status);

  if (segId) await api("DELETE", `/api/segments/${segId}`);
}

type Decision = { offer: { id: string; name: string } | null; reason: string };
type OfferStats = { name: string; impressions: number; clicks: number };

async function decide(visitorId: string): Promise<{ status: number; body: Decision; allowOrigin: string | null }> {
  const response = await fetch(`${baseUrl}/api/decide?visitorId=${visitorId}&placement=home-banner`, { headers: { Origin: siteOrigin } });
  return { status: response.status, body: (await response.json()) as Decision, allowOrigin: response.headers.get("access-control-allow-origin") };
}

async function seasonTicketStats(): Promise<OfferStats | undefined> {
  const { offers } = (await getJson("/api/offers?traffic=test")) as { offers: OfferStats[] };
  return offers.find((offer) => offer.name === "Season ticket");
}

async function checkOffers(): Promise<void> {
  const member = testCustomer();
  const browser = randomUUID();
  const minute = 60_000;
  const click = { page: "/", label: "smoke" };

  await postAt(browser, "user.identified", { customerId: member }, -20 * minute);
  for (const offset of [-10, -9, -8]) await postAt(browser, "booking.button_clicked", click, offset * minute);
  const ready = await waitFor(async () => {
    const names = (await segmentsOf(member)).filter((s) => s.exitedAt === null).map((s) => s.name);
    return names.includes("Keen bookers");
  });

  const keen = await decide(browser);
  check("in segment: cohort offer beats fallback (Season ticket > Next match)", ready && keen.body.offer?.name === "Season ticket" && keen.body.reason.includes("Keen bookers"), keen.body);
  check("decide answers the demo site through CORS", keen.allowOrigin === siteOrigin, keen.allowOrigin);

  const stranger = await decide(randomUUID());
  check("unknown browser gets the fallback offer", stranger.body.offer?.name === "Next match" && stranger.body.reason === "Shown to everyone", stranger.body);

  const badVisitor = await decide("not-a-uuid");
  check("bad visitor ID answers 400", badVisitor.status === 400, badVisitor.status);

  const before = await seasonTicketStats();
  const offerId = keen.body.offer?.id ?? randomUUID();
  await postAt(browser, "nudge.displayed", { nudgeId: offerId, placement: "home-banner" }, 0);
  await postAt(browser, "nudge.clicked", { nudgeId: offerId, placement: "home-banner" }, 0);
  const after = await seasonTicketStats();
  const counted = before && after && after.impressions - before.impressions === 1 && after.clicks - before.clicks === 1;
  check("shown and clicked nudge events count for the offer", Boolean(counted), { before, after });

  const badOffer = await post("/collect", JSON.stringify({ ...makeEvent("x"), type: "offer.clicked", payload: { offerId: "nope", placement: "home-banner" } }));
  check("offer event with a bad offerId answers 400 INVALID_PAYLOAD", badOffer.status === 400 && errorCode(badOffer) === "INVALID_PAYLOAD", badOffer.status);
}

type Run = { personId: string; status: string; stepIndex: number };

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function runOf(journeyId: string, person: string): Promise<Run | undefined> {
  const detail = await getJson(`/api/journeys/${journeyId}?traffic=test`);
  return (detail.recentRuns as Run[] | undefined)?.find((run) => run.personId === person);
}

async function checkJourneys(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const segments = (await getJson("/api/segments")).segments as { id: string; name: string }[];
  const offers = (await getJson("/api/offers")).offers as { id: string; name: string }[];
  const keenSeg = segments.find((s) => s.name === "Keen bookers")?.id;
  const fallbackOffer = offers.find((o) => o.name === "Next match")?.id;

  const createA = await api("POST", "/api/journeys", {
    name: `smoke A ${tag}`, entrySegmentId: keenSeg,
    steps: [
      { kind: "wait", amount: 2, unit: "seconds" },
      { kind: "check", test: "is_member", expect: true },
      { kind: "show_offer", offerId: fallbackOffer, days: 1 },
      { kind: "message", channel: "in_app", subject: "Welcome to orbit loop" },
    ],
  });
  const createB = await api("POST", "/api/journeys", {
    name: `smoke B ${tag}`, entrySegmentId: keenSeg,
    steps: [{ kind: "check", test: "did_event", eventType: "member.signed_in", expect: true }, { kind: "message", channel: "push", subject: "x" }],
  });
  const idA = (createA.body.journey as { id: string } | undefined)?.id ?? "";
  const idB = (createB.body.journey as { id: string } | undefined)?.id ?? "";
  check("new journeys are saved as drafts (201)", createA.status === 201 && createB.status === 201, [createA.status, createB.status]);
  await api("POST", `/api/journeys/${idA}/publish`);
  await api("POST", `/api/journeys/${idB}/publish`);

  const member = testCustomer();
  const browser = randomUUID();
  const minute = 60_000;
  await postAt(browser, "user.identified", { customerId: member }, -60_000);
  for (const offset of [-3, -2, -1]) await postAt(browser, "booking.button_clicked", { page: "/", label: "smoke" }, offset * minute);

  const completed = await waitFor(async () => (await runOf(idA, member))?.status === "completed", 30_000);
  check("member goes through every step of journey A", completed, await runOf(idA, member));
  const left = await runOf(idB, member);
  check("journey B: fails its check, leaves at step 1", left?.status === "exited" && left.stepIndex === 0, left);

  const viaJourney = await decide(browser);
  check("journey's offer beats the normal decision", viaJourney.body.offer?.name === "Next match" && viaJourney.body.reason.includes(`smoke A ${tag}`), viaJourney.body);

  const deleteLive = await api("DELETE", `/api/journeys/${idB}`);
  check("a live journey can't be deleted (409)", deleteLive.status === 409, deleteLive.status);

  await api("POST", `/api/journeys/${idA}/stop`);
  await api("POST", `/api/journeys/${idB}/stop`);
  const afterStop = await decide(browser);
  check("stopping takes the journey's offer away", afterStop.body.offer?.name === "Season ticket", afterStop.body);

  const removed = [await api("DELETE", `/api/journeys/${idA}`), await api("DELETE", `/api/journeys/${idB}`)];
  check("stopped journeys can be deleted (204)", removed.every((r) => r.status === 204), removed.map((r) => r.status));

  const bad = await api("POST", "/api/journeys", { name: `smoke bad ${tag}`, entrySegmentId: keenSeg, steps: [{ kind: "wait", amount: 0, unit: "weeks" }] });
  check("bad journey answers 400 INVALID_JOURNEY", bad.status === 400 && (bad.body.error as { code?: string } | undefined)?.code === "INVALID_JOURNEY", bad.status);
}

// The console: every page loads, and earlier addresses redirect cleanly.
async function checkConsole(): Promise<void> {
  const pages = ["journeys", "friction", "pulse", "signals", "graph", "profiles", "groups", "nudges", "loops", "trust", "connect", "destinations", "admin"];
  const failures: string[] = [];
  for (const page of pages) {
    const response = await fetch(`${baseUrl}/app/${page}`);
    const html = await response.text();
    if (response.status !== 200 || !html.includes("data-tool=")) failures.push(page);
  }
  const home = await fetch(`${baseUrl}/app`);
  if (home.status !== 200) failures.push("today");
  check("every orbit experience page loads (Today + 13)", failures.length === 0, failures);

  const post = (body: object) => fetch(`${baseUrl}/api/ex/fixes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const badFix = await post({ task: "not_a_task", dimension: "effort", how: "nudge" });
  check("a fix for a task nobody scores is refused (400)", badFix.status === 400, badFix.status);

  const moved: Record<string, string> = { "/app/cohorts?id=x": "/app/groups?id=x", "/app/actions": "/app/nudges" };
  const wrong: Record<string, string | null> = {};
  for (const [from, to] of Object.entries(moved)) {
    const response = await fetch(`${baseUrl}${from}`, { redirect: "manual" });
    if (response.status !== 302 || response.headers.get("location") !== to) wrong[from] = response.headers.get("location");
  }
  check("earlier addresses lead to the new pages, keeping the query", Object.keys(wrong).length === 0, wrong);
}

// Going live: the console is private, public endpoints stay public, the new
// general events work, a person can be forgotten, and big bodies are refused.
async function checkGoLive(): Promise<void> {
  const health = await realFetch(`${baseUrl}/healthz`);
  check("health check answers 200", health.status === 200, health.status);

  const session = (await (await realFetch(`${baseUrl}/api/session`)).json()) as { authRequired?: boolean };
  if (session.authRequired) {
    const api = await realFetch(`${baseUrl}/api/events`);
    const page = await realFetch(`${baseUrl}/app/profiles`, { redirect: "manual" });
    check("without signing in: APIs 401, pages go to sign-in", api.status === 401 && page.status === 302 && (page.headers.get("location") ?? "").startsWith("/app/login"), { api: api.status, page: page.status });
    const wrong = await realFetch(`${baseUrl}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "not-the-password" }) });
    check("a wrong password is refused (401)", wrong.status === 401, wrong.status);
  }

  const browser = randomUUID();
  const customer = `TEST-9${String(Math.floor(Math.random() * 999)).padStart(3, "0")}.cust`;
  const minute = 60_000;
  const before = Date.now();
  await postAt(browser, "page.viewed", { url: "https://example.com/pricing", title: "Pricing" }, -3 * minute);
  await postAt(browser, "link.clicked", { url: "https://example.com/signup", text: "Sign up" }, -2 * minute);
  await postAt(browser, "user.identified", { customerId: customer }, -1 * minute);
  const found = await lookupAfterRebuild(customer, new Date(before));
  check("general events + Orbit.identify make a profile by customer ID", found?.memberNumber === customer && found.visitorIds.includes(browser), found);

  const forget = await fetch(`${baseUrl}/api/profiles/${encodeURIComponent(customer)}`, { method: "DELETE" });
  const forgot = (await forget.json()) as { eventsDeleted?: number };
  const after = await lookup(customer);
  const timeline = await fetch(`${baseUrl}/api/profiles/${browser}/events`);
  check("forget a person: events and profile are gone", forget.status === 200 && (forgot.eventsDeleted ?? 0) >= 3 && after.status === 404 && timeline.status === 404, { status: forget.status, forgot, lookup: after.status, timeline: timeline.status });

  const big = await post("/collect", JSON.stringify({ ...makeEvent("x".repeat(20_000)) }));
  check("an event bigger than 16 KB is refused (413)", big.status === 413, big.status);
}

async function checkDynamicSchemasAndSources(): Promise<void> {
  const badKey = await post("/collect", JSON.stringify(makeEvent("bad-key")), { "X-Orbit-Key": "wrong_key" });
  check("bad X-Orbit-Key answers 401 INVALID_SOURCE_KEY", badKey.status === 401 && errorCode(badKey) === "INVALID_SOURCE_KEY", badKey);

  const srcKey = `smoke_key_${randomUUID().slice(0, 8)}`;
  const srcRes = await api("POST", "/api/sources", { id: "smoke-web", name: "Smoke Web", kind: "web", writeKey: srcKey });
  const schRes = await api("POST", "/api/schemas", {
    type: "smoke.custom",
    sourceKind: "web",
    labelSingular: "custom check",
    labelPlural: "custom checks",
    payloadSchema: {
      type: "object",
      required: ["action", "count"],
      additionalProperties: false,
      properties: { action: { type: "string", minLength: 1 }, count: { type: "integer", minimum: 1 } },
    },
  });
  check("dynamic source & schema registration returns 201", srcRes.status === 201 && schRes.status === 201, { srcRes, schRes });

  const browser = randomUUID();
  const customer = testCustomer();
  const key = { "X-Orbit-Key": srcKey };
  const minute = 60_000;
  const before = Date.now();

  const idRes = await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId: browser, type: "user.identified",
    timestamp: new Date(Date.now() - 3 * minute).toISOString(), sentAt: new Date().toISOString(),
    payload: { customerId: customer },
  }), key);
  check("valid X-Orbit-Key tags sourceId (smoke-web)", idRes.status === 201 && idRes.body.sourceId === "smoke-web", idRes.body);

  const customRes = await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId: browser, type: "smoke.custom",
    timestamp: new Date(Date.now() - 2 * minute).toISOString(), sentAt: new Date().toISOString(),
    payload: { action: "saved", count: 2 },
  }), key);
  check("custom dynamic schema accepts matching payload", customRes.status === 201, customRes.body);

  const badCustom = await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId: browser, type: "smoke.custom",
    timestamp: new Date().toISOString(), sentAt: new Date().toISOString(),
    payload: { action: "saved", extraField: "nope" },
  }), key);
  check("dynamic schema rejects missing/extra fields (400 INVALID_PAYLOAD)", badCustom.status === 400 && errorCode(badCustom) === "INVALID_PAYLOAD", badCustom);

  await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId: browser, type: "profile.updated",
    timestamp: new Date(Date.now() - 2 * minute).toISOString(), sentAt: new Date().toISOString(),
    payload: { role: "associate", lang: "en" },
  }), key);
  await post("/collect", JSON.stringify({
    eventId: randomUUID(), visitorId: browser, type: "profile.updated",
    timestamp: new Date(Date.now() - 1 * minute).toISOString(), sentAt: new Date().toISOString(),
    payload: { role: "manager", site: "PLANT-A" },
  }), key);

  const found = (await lookupAfterRebuild(customer, new Date(before))) as (Profile & { attributes?: Record<string, string> }) | undefined;
  check(
    "profile.updated merges timestamp-ordered attributes on CDP profile",
    found?.attributes?.role === "manager" && found?.attributes?.site === "PLANT-A" && found?.attributes?.lang === "en",
    found?.attributes,
  );
  await fetch(`${baseUrl}/api/profiles/${encodeURIComponent(customer)}`, { method: "DELETE" });
}

async function checkServerEventsAndTaskMetrics(): Promise<void> {
  const srvKey = `orbit_smoke_srv_${randomUUID().slice(0, 8)}`;
  const webKey = `orbit_smoke_web2_${randomUUID().slice(0, 8)}`;
  await api("POST", "/api/sources", { id: "smoke-server", name: "Smoke Server", kind: "server", writeKey: srvKey });
  await api("POST", "/api/sources", { id: "smoke-web2", name: "Smoke Web 2", kind: "web", writeKey: webKey });

  const customer = testCustomer();
  const srvHeaders = { "X-Orbit-Key": srvKey };
  const webHeaders = { "X-Orbit-Key": webKey };

  // Server endpoint must reject web keys
  const rejectedKey = await post("/collect/server", JSON.stringify({
    eventId: randomUUID(), customerId: customer, type: "profile.updated",
    timestamp: new Date().toISOString(), payload: { role: "lead" },
  }), webHeaders);
  check("POST /collect/server rejects web key (401 INVALID_SOURCE_KEY)", rejectedKey.status === 401 && errorCode(rejectedKey) === "INVALID_SOURCE_KEY", rejectedKey);

  // Server endpoint accepts server key without visitorId and populates profile attributes
  const before = Date.now();
  const srvEvent = await post("/collect/server", JSON.stringify({
    eventId: randomUUID(), customerId: customer, type: "profile.updated",
    timestamp: new Date().toISOString(), payload: { role: "lead", tier: "gold" },
  }), srvHeaders);
  check("POST /collect/server stores event with customerId and no visitorId (201)", srvEvent.status === 201 && srvEvent.body.sourceId === "smoke-server", srvEvent.body);

  const found = (await lookupAfterRebuild(customer, new Date(before))) as (Profile & { attributes?: Record<string, string> }) | undefined;
  check(
    "server profile.updated creates CDP profile and attributes without visitorId",
    found?.attributes?.role === "lead" && found?.attributes?.tier === "gold",
    found?.attributes,
  );

  // Attribute audience matches server-created profile
  const segRes = await api("POST", "/api/segments", {
    name: `Smoke Leads ${randomUUID().slice(0, 6)}`,
    description: "Smoke test attribute_equals segment",
    rule: { all: [{ kind: "attribute_equals", key: "tier", value: "gold" }] },
  });
  const segId = (segRes.body.segment as { id: string } | undefined)?.id ?? (segRes.body.id as string | undefined);
  check("attribute_equals segment created (201)", segRes.status === 201 && Boolean(segId), segRes.body);
  if (segId) {
    await api("POST", "/api/segments/evaluate", {});
    const segDetail = await getJson(`/api/segments/${segId}?traffic=test`);
    const members = (segDetail.members as { personId: string }[] | undefined) ?? [];
    check("attribute_equals segment includes server-synced profile", members.some((m) => m.personId === customer), { segId, count: members.length });

    // Server /api/decide with maxImpressions7d cap
    const placement = `smoke-slot-${randomUUID().slice(0, 6)}`;
    const offerRes = await api("POST", "/api/offers", {
      name: `Smoke Offer ${randomUUID().slice(0, 6)}`,
      placement,
      segmentId: segId,
      priority: 50,
      headline: "Smoke headline",
      body: "Smoke body",
      ctaLabel: "Open",
      ctaTarget: "/services/smoke",
      maxImpressions7d: 1,
    });
    const offerId = (offerRes.body.offer as { id: string } | undefined)?.id ?? (offerRes.body.id as string | undefined);
    check("POST /api/offers creates capped offer with app path (201)", offerRes.status === 201 && Boolean(offerId), offerRes.body);

    if (offerId) {
      const dec1 = await fetch(`${baseUrl}/api/decide?customerId=${encodeURIComponent(customer)}&placement=${encodeURIComponent(placement)}`, { headers: srvHeaders });
      const dec1Body = await dec1.json() as { offer?: { id: string } | null };
      check("GET /api/decide?customerId=... returns matching offer with server key", dec1.status === 200 && dec1Body.offer?.id === offerId, dec1Body);

      // Record one offer.displayed so frequency cap (maxImpressions7d: 1) blocks the next decide
      await post("/collect/server", JSON.stringify({
        eventId: randomUUID(), customerId: customer, type: "offer.displayed",
        timestamp: new Date().toISOString(), payload: { offerId, placement },
      }), srvHeaders);
      const dec2 = await fetch(`${baseUrl}/api/decide?customerId=${encodeURIComponent(customer)}&placement=${encodeURIComponent(placement)}`, { headers: srvHeaders });
      const dec2Body = await dec2.json() as { offer?: { id: string } | null };
      check("GET /api/decide enforces maxImpressions7d cap", dec2.status === 200 && dec2Body.offer === null, dec2Body);

      await api("PATCH", `/api/offers/${offerId}`, { active: false });
      // Leave nothing behind: the offer and its made-up spot.
      await api("DELETE", `/api/offers/${offerId}`);
      await api("DELETE", `/api/placements/${placement}`);
    }

    // Event-triggered journey (register a server-kind schema)
    await api("POST", "/api/schemas", {
      type: "smoke.server_event",
      sourceKind: "server",
      labelSingular: "server trigger",
      labelPlural: "server triggers",
      payloadSchema: {
        type: "object",
        required: ["action"],
        additionalProperties: false,
        properties: { action: { type: "string", minLength: 1 } },
      },
    });
    const jRes = await api("POST", "/api/journeys", {
      name: `Smoke Event Journey ${randomUUID().slice(0, 6)}`,
      description: "Smoke test event-triggered journey",
      triggerType: "event",
      triggerEventType: "smoke.server_event",
      steps: [{ kind: "message", channel: "email", subject: "Triggered by smoke.server_event" }],
    });
    const jId = (jRes.body.journey as { id: string } | undefined)?.id;
    check("event-triggered journey created (201)", jRes.status === 201 && Boolean(jId), jRes.body);
    if (jId) {
      await api("POST", `/api/journeys/${jId}/publish`, {});
      const trigEventId = randomUUID();
      await post("/collect/server", JSON.stringify({
        eventId: trigEventId, customerId: customer, type: "smoke.server_event",
        timestamp: new Date().toISOString(), payload: { action: "trigger" },
      }), srvHeaders);
      const jDetail = await getJson(`/api/journeys/${jId}?traffic=test`);
      const runs = (jDetail.recentRuns as { personId: string; status: string }[] | undefined) ?? [];
      check("server event triggers live event journey immediately", runs.some((r) => r.personId === customer), runs);
      await api("POST", `/api/journeys/${jId}/stop`, {});
      await api("DELETE", `/api/journeys/${jId}`);
    }

    const segGone = await api("DELETE", `/api/segments/${segId}`);
    check("an audience nothing uses can be deleted (204)", segGone.status === 204, segGone.body);
  }
  const everySegment = (await getJson("/api/segments")).segments as { id: string; name: string }[];
  const used = everySegment.find((s) => s.name === "Keen bookers");
  if (used) {
    const refused = await api("DELETE", `/api/segments/${used.id}`);
    check("an audience used by an offer can't be deleted (409 SEGMENT_IN_USE)", refused.status === 409 && (refused.body.error as { code?: string })?.code === "SEGMENT_IN_USE", refused.body);
  }

  // Task metrics endpoint (ACT / ACTT)
  const tasksRes = await getJson("/api/reports/tasks?days=30");
  check("GET /api/reports/tasks returns task metrics array", Array.isArray(tasksRes.tasks), tasksRes);

  const approvalsRes = await getJson("/api/reports/approvals?days=30");
  check("GET /api/reports/approvals returns SLA metrics", approvalsRes.totals !== undefined && Array.isArray(approvalsRes.bySource), approvalsRes);

  const adoptionRes = await getJson("/api/reports/adoption?days=30&by=locationId");
  check("GET /api/reports/adoption returns cross-app breakdown", Array.isArray(adoptionRes.apps) && Array.isArray(adoptionRes.traits), adoptionRes);

  await api("DELETE", `/api/profiles/${encodeURIComponent(customer)}`);
}

// The offer wizard's API: spots (placements), a draft offer with a link
// that has dots, previewing it, editing it, and the reach forecast.
async function checkOfferWizard(): Promise<void> {
  const tag = randomUUID().slice(0, 6);
  const key = `smoke-spot-${tag}`;
  const spot = await api("POST", "/api/placements", { key, name: `Smoke spot ${tag}`, description: "smoke", pageUrl: "http://localhost:3001/" });
  check("POST /api/placements adds a spot (201)", spot.status === 201, spot.body);
  const again = await api("POST", "/api/placements", { key, name: "dup" });
  check("the same spot key again answers 409 PLACEMENT_TAKEN", again.status === 409 && (again.body.error as { code?: string })?.code === "PLACEMENT_TAKEN", again.body);
  const listed = (await getJson("/api/placements")).placements as { key: string }[];
  check("GET /api/placements lists the new spot", listed.some((p) => p.key === key), { count: listed.length });

  const draft = await api("POST", "/api/offers", {
    name: `Smoke draft ${tag}`, active: false, placement: key, segmentId: null, priority: 5,
    headline: "Draft headline", body: "Draft body", ctaLabel: "See it", ctaTarget: "/product.html?id=p-cap",
  });
  const draftId = draft.body.id as string | undefined;
  check("POST /api/offers saves a draft whose link has dots (201)", draft.status === 201 && Boolean(draftId), draft.body);
  if (!draftId) return;

  const visitorId = randomUUID();
  const normal = await fetch(`${baseUrl}/api/decide?visitorId=${visitorId}&placement=${key}`).then((r) => r.json()) as Decision;
  check("a draft is never decided for visitors", normal.offer === null, normal);
  const preview = await fetch(`${baseUrl}/api/decide?placement=${key}&preview=${draftId}`).then((r) => r.json()) as Decision & { preview?: boolean };
  check("/api/decide?preview=<id> shows the draft, marked as a preview", preview.preview === true && preview.offer?.id === draftId, preview);
  const elsewhere = await fetch(`${baseUrl}/api/decide?placement=home-banner&preview=${draftId}`).then((r) => r.json()) as Decision;
  check("a preview only fills its own spot", elsewhere.offer === null, elsewhere);
  const badPreview = await fetch(`${baseUrl}/api/decide?placement=${key}&preview=nope`);
  check("a preview id that isn't a UUID answers 400", badPreview.status === 400, badPreview.status);

  const edited = await api("PUT", `/api/offers/${draftId}`, {
    name: `Smoke draft ${tag} v2`, active: false, placement: key, segmentId: null, priority: 7,
    headline: "Edited headline", body: "Draft body", ctaLabel: "See it", ctaTarget: "#newsletter",
  });
  check("PUT /api/offers/:id edits the offer in place", edited.status === 200, edited.body);
  const others = (await getJson("/api/offers")).offers as { id: string; name: string }[];
  const other = others.find((o) => o.id !== draftId);
  if (other) {
    const clash = await api("PUT", `/api/offers/${draftId}`, {
      name: other.name, active: false, placement: key, segmentId: null, priority: 7,
      headline: "x", body: "x", ctaLabel: "x", ctaTarget: "#x",
    });
    check("renaming to another offer's name answers 409 OFFER_NAME_TAKEN",
      clash.status === 409 && (clash.body.error as { code?: string })?.code === "OFFER_NAME_TAKEN", clash.body);
  }

  const forecast = await getJson(`/api/offers/forecast?placement=${key}&priority=7&excludeOfferId=${draftId}`);
  check("GET /api/offers/forecast counts the audience and who would see it",
    typeof forecast.audience === "number" && forecast.wouldSee === forecast.audience && Array.isArray(forecast.lostTo), forecast);
  const badForecast = await api("GET", `/api/offers/forecast?placement=${key}&priority=-1`);
  check("a forecast with a bad priority answers 400", badForecast.status === 400, badForecast.body);

  const live = await api("PATCH", `/api/offers/${draftId}`, { active: true });
  const refused = await api("DELETE", `/api/offers/${draftId}`);
  check("a live offer can't be deleted (409 OFFER_LIVE)", live.status === 200 && refused.status === 409, refused.body);
  const inUse = await api("DELETE", `/api/placements/${key}`);
  check("a spot with offers can't be deleted (409 PLACEMENT_IN_USE)", inUse.status === 409, inUse.body);
  await api("PATCH", `/api/offers/${draftId}`, { active: false });
  const gone = await api("DELETE", `/api/offers/${draftId}`);
  const spotGone = await api("DELETE", `/api/placements/${key}`);
  check("a paused offer and its empty spot can be deleted (204)", gone.status === 204 && spotGone.status === 204, { gone: gone.status, spotGone: spotGone.status });
}

// The analysis tools, counted on one test person's own visits: a campaign
// landing, a second page, then the reports. Plus their error answers.
async function checkAnalysisTools(): Promise<void> {
  const member = testCustomer();
  const browser = randomUUID();
  const tag = `smk${randomUUID().slice(0, 6)}`;
  await postAt(browser, "user.identified", { customerId: member }, -5 * 60_000);
  await postAt(browser, "page.viewed", { url: "http://localhost:3001/", utmSource: tag, utmMedium: "email", utmCampaign: tag }, -4 * 60_000);
  await postAt(browser, "page.viewed", { url: "http://localhost:3001/shop.html" }, -3 * 60_000);

  type Row = { value: string; people: number };
  const bySource = (await getJson("/api/reports/acquisition?traffic=test&by=source")).rows as Row[];
  check("acquisition credits the person to their campaign source", bySource.some((r) => r.value === tag && r.people === 1), bySource.slice(0, 5));
  const byChannel = (await getJson("/api/reports/acquisition?traffic=test&by=channel&model=last")).rows as Row[];
  check("acquisition groups utm_medium=email as the Email channel", byChannel.some((r) => r.value === "Email" && r.people >= 1), byChannel);

  const pages = await getJson("/api/reports/pages?traffic=test&page=/shop.html");
  const flow = pages.flow as { page: string; from: { page: string }[] };
  check("pages and paths: /shop.html was reached from /", flow.page === "/shop.html" && flow.from.some((f) => f.page === "/"), flow);

  const funnel = await getJson("/api/reports/funnel-builder?traffic=test&steps=user.identified,page.viewed");
  const steps = funnel.steps as { people: number }[] | undefined;
  check("funnel builder counts people who did the steps in order", Array.isArray(steps) && steps.length === 2 && steps[1]!.people >= 1, funnel);

  const retention = await getJson("/api/reports/retention?traffic=test");
  check("retention returns cohorts", Array.isArray(retention.cohorts) && (retention.cohorts as unknown[]).length >= 1, retention);

  const revenue = await api("GET", "/api/reports/revenue?traffic=test");
  check("revenue report answers 200", revenue.status === 200 && "availableEvents" in revenue.body, revenue.body);

  const nobody = await getJson(`/api/reports/trend?traffic=test&segment=${randomUUID()}`);
  check("an audience filter with no members counts nobody", (nobody.totals as { people: number }).people === 0, nobody.totals);

  const bad: [string, string][] = [
    ["/api/reports/funnel-builder?steps=page.viewed", "INVALID_STEPS"],
    ["/api/reports/funnel-builder?steps=page.viewed,no.such_event", "INVALID_STEPS"],
    ["/api/reports/acquisition?model=middle", "INVALID_MODEL"],
    ["/api/reports/pages?page=shop", "INVALID_PAGE"],
    ["/api/reports/revenue?event=page.viewed", "INVALID_EVENT"],
    ["/api/reports/trend?segment=nope", "INVALID_SEGMENT"],
  ];
  for (const [url, code] of bad) {
    const reply = await api("GET", url);
    check(`${url} answers 400 ${code}`, reply.status === 400 && (reply.body.error as { code?: string })?.code === code, reply.body);
  }
}

// Journeys with a branch and a goal, run for real on fast waits:
// A views a page after starting (yes path), B doesn't (no path), and C does
// the goal (signs in) and leaves as converted. Then editing rules.
async function checkJourneyBranchesAndGoals(): Promise<void> {
  const tag = randomUUID().slice(0, 6);
  const created = await api("POST", "/api/journeys", {
    name: `Smoke branch journey ${tag}`,
    triggerType: "event", triggerEventType: "smoke.test", goalEventType: "user.identified",
    steps: [
      { kind: "wait", amount: 3, unit: "seconds" },
      { kind: "branch", condition: { test: "did_event", eventType: "page.viewed" },
        yes: [{ kind: "message", channel: "email", subject: "You looked around" }],
        no: [{ kind: "wait", amount: 1, unit: "seconds" }, { kind: "message", channel: "email", subject: "Come and look" }] },
    ],
  });
  const id = (created.body.journey as { id: string } | undefined)?.id;
  check("a journey with a branch and a goal is saved (201)", created.status === 201 && Boolean(id), created.body);
  if (!id) return;

  const live = await api("PUT", `/api/journeys/${id}`, { name: `Smoke branch journey ${tag}`, triggerType: "event", triggerEventType: "smoke.test", steps: [{ kind: "wait", amount: 1, unit: "seconds" }] });
  check("a draft can be edited with PUT (200)", live.status === 200, live.body);
  // Put the real steps back, then publish.
  await api("PUT", `/api/journeys/${id}`, {
    name: `Smoke branch journey ${tag}`,
    triggerType: "event", triggerEventType: "smoke.test", goalEventType: "user.identified",
    steps: [
      { kind: "wait", amount: 3, unit: "seconds" },
      { kind: "branch", condition: { test: "did_event", eventType: "page.viewed" },
        yes: [{ kind: "message", channel: "email", subject: "You looked around" }],
        no: [{ kind: "wait", amount: 1, unit: "seconds" }, { kind: "message", channel: "email", subject: "Come and look" }] },
    ],
  });
  await api("POST", `/api/journeys/${id}/publish`, {});
  const editLive = await api("PUT", `/api/journeys/${id}`, { name: "x", triggerType: "event", triggerEventType: "smoke.test", steps: [{ kind: "wait", amount: 1, unit: "seconds" }] });
  check("a live journey can't be edited (409 NOT_A_DRAFT)", editLive.status === 409 && (editLive.body.error as { code?: string })?.code === "NOT_A_DRAFT", editLive.body);

  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const start = (visitor: string) => post("/collect", JSON.stringify({ ...makeEvent(`journey-${tag}`), visitorId: visitor }));
  await Promise.all([start(a), start(b), start(c)]);
  await postAt(a, "page.viewed", { url: "http://localhost:3001/shop.html" }, 0);
  await postAt(c, "user.identified", { customerId: testCustomer() }, 0);

  type Node = { kind: string; tookYes?: number; tookNo?: number };
  type Detail = { tree: Node[]; totals: { converted: number; completed: number } };
  let detail: Detail | null = null;
  const done = await waitFor(async () => {
    detail = (await getJson(`/api/journeys/${id}?traffic=test`)) as unknown as Detail;
    const branch = detail.tree[1];
    return (branch?.tookYes ?? 0) >= 1 && (branch?.tookNo ?? 0) >= 1 && detail.totals.converted >= 1;
  }, 30_000);
  check("people take the yes and no paths, and the goal converts one", done, detail);

  const copy = await api("POST", `/api/journeys/${id}/duplicate`, {});
  const copyJourney = copy.body.journey as { id: string; name: string; status: string } | undefined;
  check("duplicating a live journey makes a draft called (v2)", copy.status === 201 && copyJourney?.status === "draft" && /\(v2\)$/.test(copyJourney.name), copy.body);

  const tooDeep = await api("POST", "/api/journeys", {
    name: `Smoke too deep ${tag}`, triggerType: "event", triggerEventType: "smoke.test",
    steps: [{ kind: "branch", condition: { test: "is_member" }, no: [], yes: [
      { kind: "branch", condition: { test: "is_member" }, no: [], yes: [
        { kind: "branch", condition: { test: "is_member" }, yes: [], no: [] }] }] }],
  });
  check("branches nested three deep are refused (400)", tooDeep.status === 400, tooDeep.body);
  const badGoal = await api("POST", "/api/journeys", {
    name: `Smoke bad goal ${tag}`, triggerType: "event", triggerEventType: "smoke.test", goalEventType: "no.such_event",
    steps: [{ kind: "wait", amount: 1, unit: "seconds" }],
  });
  check("a goal that isn't a known event type answers 400 UNKNOWN_EVENT_TYPE", badGoal.status === 400 && (badGoal.body.error as { code?: string })?.code === "UNKNOWN_EVENT_TYPE", badGoal.body);

  // Leave nothing behind.
  await api("POST", `/api/journeys/${id}/stop`, {});
  await api("DELETE", `/api/journeys/${id}`);
  if (copyJourney) await api("DELETE", `/api/journeys/${copyJourney.id}`);
}

// Workspaces are kept apart. Uses the smoke workspace's two sandboxes only:
// an event sent with the dev key lands in dev and is invisible in prod; an
// offer made in dev can't be previewed with prod's key; keys pick the
// sandbox, whatever the request says it wants.
async function checkWorkspaceIsolation(): Promise<void> {
  const DEV = { "X-Orbit-Space": "smoke/dev" };
  const DEV_KEY = process.env.SMOKE_DEV_WEB_KEY ?? "orbit_smoke_dev_web";
  const spaces = (await getJson("/api/spaces")).spaces as { ref: string }[];
  check("GET /api/spaces lists the smoke workspace's prod and dev", ["smoke/prod", "smoke/dev"].every((r) => spaces.some((x) => x.ref === r)), spaces.map((x) => x.ref));

  const marker = `isolation-${randomUUID()}`;
  const sent = await post("/collect", JSON.stringify(makeEvent(marker)), { "X-Orbit-Key": DEV_KEY });
  check("an event sent with the dev key is stored (201)", sent.status === 201, sent.body);
  const inDev = (await (await fetch(`${baseUrl}/api/events?limit=20&traffic=all`, { headers: DEV })).json()) as { events: { payload: { marker?: string } }[] };
  const inProd = (await getJson("/api/events?limit=50&traffic=all")).events as { payload: { marker?: string } }[];
  check("it shows in the dev sandbox", inDev.events.some((e) => e.payload.marker === marker), inDev.events.length);
  check("and never in the prod sandbox", !inProd.some((e) => e.payload.marker === marker), inProd.length);

  // The key wins: asking for prod while sending dev's key still lands in dev.
  const marker2 = `isolation-${randomUUID()}`;
  await post("/collect", JSON.stringify(makeEvent(marker2)), { "X-Orbit-Key": DEV_KEY, "X-Orbit-Space": "smoke/prod" });
  const prodAgain = (await getJson("/api/events?limit=50&traffic=all")).events as { payload: { marker?: string } }[];
  check("a key's sandbox can't be overridden by a header", !prodAgain.some((e) => e.payload.marker === marker2), prodAgain.length);

  const created = await (await fetch(`${baseUrl}/api/offers`, {
    method: "POST", headers: { "Content-Type": "application/json", ...DEV },
    body: JSON.stringify({ name: `Smoke isolation ${marker.slice(-6)}`, active: false, placement: "home-banner", segmentId: null, priority: 1, headline: "Dev only", body: "Dev only", ctaLabel: "Go", ctaTarget: "#dev" }),
  })).json() as { id?: string };
  const id = created.id;
  if (id) {
    // Like a browser: no cookie, no headers, just the site's key in ?k=.
    const fromDev = await (await realFetch(`${baseUrl}/api/decide?placement=home-banner&preview=${id}&k=${DEV_KEY}`)).json() as { offer: unknown };
    const fromProd = await (await realFetch(`${baseUrl}/api/decide?placement=home-banner&preview=${id}&k=${SMOKE_WEB_KEY}`)).json() as { offer: unknown };
    check("a dev offer previews with the dev key", fromDev.offer !== null, fromDev);
    check("and is unknown to the prod sandbox", fromProd.offer === null, fromProd);
    await fetch(`${baseUrl}/api/offers/${id}`, { method: "DELETE", headers: DEV });
  } else {
    check("an offer can be made in the dev sandbox", false, created);
  }

  const noKey = await realFetch(`${baseUrl}/collect`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(makeEvent(marker)) });
  check("an event with no key has no workspace (401)", noKey.status === 401, noKey.status);
}

// People and roles: a temporary person is added, signs in with their
// temporary password, and is checked as a viewer (looks, can't change, can't
// see other workspaces or admin), then as an owner (runs only their own
// workspace). The admin can't lock themselves out; the audit log records it
// all. The person is removed at the end.
async function checkPeopleAndRoles(): Promise<void> {
  const login = `smoke-person-${randomUUID().slice(0, 6)}`;
  const added = await api("POST", "/api/admin/users", { login, name: "Smoke person" });
  const temp = added.body.temporaryPassword as string | undefined;
  check("an admin adds a person with a temporary password (201)", added.status === 201 && typeof temp === "string", added.body);
  if (!temp) return;
  const userId = added.body.id as string;
  await api("PUT", "/api/admin/memberships", { login, workspace: "smoke", role: "viewer" });

  // Their own browser: no admin cookie, their own session.
  const signIn = await realFetch(`${baseUrl}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: login, password: temp }) });
  const theirs = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const signed = await signIn.json() as { mustChangePassword?: boolean };
  check("they sign in and are asked to change the temporary password", signIn.ok && signed.mustChangePassword === true, signed);
  const as = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cookie", theirs);
    return realFetch(`${baseUrl}${path}`, { ...init, headers });
  };
  const asJson = async (path: string, init: RequestInit = {}) => {
    const r = await as(path, init);
    return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> };
  };

  const look = await asJson("/api/offers");
  check("a viewer can look (GET /api/offers 200)", look.status === 200, look.status);
  const change = await asJson("/api/segments/evaluate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  check("a viewer can't change anything (403 VIEW_ONLY)", change.status === 403 && (change.body.error as { code?: string })?.code === "VIEW_ONLY", change.body);
  const spaces = ((await asJson("/api/spaces")).body.spaces as { ref: string }[]).map((x) => x.ref);
  check("they only see the workspaces they belong to", spaces.length > 0 && spaces.every((r) => r.startsWith("smoke/")), spaces);
  const sneak = await asJson("/api/session", { headers: { "X-Orbit-Space": "club/prod" } });
  check("asking for another workspace keeps them in their own", (sneak.body.workspace as { slug?: string } | null)?.slug === "smoke", sneak.body.workspace);
  const adminOnly = await asJson("/api/admin/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: "nope-x" }) });
  check("a viewer can't add people (403)", adminOnly.status === 403, adminOnly.status);

  const changed = await asJson("/api/account/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ current: temp, next: `smoke-${randomUUID()}` }) });
  const after = await asJson("/api/session");
  check("they change their own password; the reminder goes away", changed.status === 200 && (after.body.user as { mustChangePassword?: boolean })?.mustChangePassword === false, changed.body);

  await api("PUT", "/api/admin/memberships", { login, workspace: "smoke", role: "owner" });
  const ownSettings = await asJson("/api/admin/workspaces/smoke", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversionLabel: "Bookings" }) });
  check("an owner can change their workspace's settings", ownSettings.status === 200, ownSettings.body);
  const otherSettings = await asJson("/api/admin/workspaces/msil", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversionLabel: "Hacked" }) });
  check("but not another workspace's (404)", otherSettings.status === 404, otherSettings.body);
  const overview = (await asJson("/api/admin/overview")).body as { workspaces: { slug: string }[]; users: unknown[] };
  check("an owner's admin page shows only their workspace and no people list", overview.workspaces.every((w) => w.slug === "smoke") && overview.users.length === 0, overview.workspaces.map((w) => w.slug));

  // Only when smoke is signed in as that admin: on an open local console it
  // isn't anyone, and the request would really disable the admin account.
  const myLogin = ((await getJson("/api/session")).user as { login?: string } | null)?.login;
  const me = ((await getJson("/api/admin/overview")).users as { id: string; login: string }[] | undefined)?.find((u) => u.login === myLogin);
  if (me && myLogin !== "local") {
    const lockout = await api("PATCH", `/api/admin/users/${me.id}`, { disabled: true });
    check("an admin can't disable themselves (400 SELF_LOCKOUT)", lockout.status === 400 && (lockout.body.error as { code?: string })?.code === "SELF_LOCKOUT", lockout.body);
  }
  const audit = (await getJson("/api/admin/audit?workspace=smoke&limit=50")).entries as { login: string; status: number }[];
  check("the audit log records the viewer's refused change", audit.some((e) => e.login === login && e.status === 403), audit.slice(0, 5));

  // Their cookie stops naming them at once (with sign-in on, they get 401;
  // on an open local console they fall back to the anonymous local user).
  const removed = await api("DELETE", `/api/admin/users/${userId}`);
  const gone = await asJson("/api/session");
  check("a removed person is signed out at once", removed.status === 204 && (gone.body.user as { login?: string } | null)?.login !== login, { removed: removed.status, after: gone.body.user });
}

// Connecting a source from the console, the event-type builder's rules, and
// templates. Sources and the template run in the smoke workspace only.
async function checkConnect(): Promise<void> {
  const created = await api("POST", "/api/sources/new", { name: `Smoke site ${randomUUID().slice(0, 4)}`, kind: "web" });
  const key = created.body.key as string | undefined;
  const id = created.body.id as string | undefined;
  check("a source made from the console gets a key once (201)", created.status === 201 && typeof key === "string" && key.startsWith("orb_web_"), created.status);
  if (!key || !id) return;
  const withKey = (k: string) => ({ "X-Orbit-Key": k });
  const first = await post("/collect", JSON.stringify(makeEvent(`connect-${id}`)), withKey(key));
  check("its first event is stored and names the source", first.status === 201 && first.body.sourceId === id, first.body);
  await post("/collect", JSON.stringify({ ...makeEvent("connect-bad"), type: "page.viewed", payload: { nope: true } }), withKey(key));
  const status = await getJson(`/api/sources/${id}/status`);
  const rejected = status.rejected as { code: string }[];
  check("its status shows the event and the refusal with its reason", (status.total as number) >= 1 && rejected.some((r) => r.code === "INVALID_PAYLOAD"), { total: status.total, rejected });

  const rotated = await api("POST", `/api/sources/${id}/rotate`);
  const newKey = rotated.body.key as string;
  const oldTry = await post("/collect", JSON.stringify(makeEvent("connect-old")), withKey(key));
  const newTry = await post("/collect", JSON.stringify(makeEvent("connect-new")), withKey(newKey));
  check("a new key works and the old one stops at once", oldTry.status === 401 && newTry.status === 201, { old: oldTry.status, new: newTry.status });
  await api("PATCH", `/api/sources/${id}`, { active: false });
  const offTry = await post("/collect", JSON.stringify(makeEvent("connect-off")), withKey(newKey));
  check("a switched-off source is refused (401)", offTry.status === 401, offTry.status);

  const broken = await api("POST", "/api/schemas", { type: "smoke.broken_rule", payloadSchema: { type: "object", properties: { a: { type: "not-a-type" } } }, labelSingular: "x", labelPlural: "x" });
  check("an event rule that doesn't work is refused before saving (400 INVALID_SCHEMA)", broken.status === 400 && (broken.body.error as { code?: string })?.code === "INVALID_SCHEMA", broken.body);
  const typeName = `smoke.built_${randomUUID().slice(0, 6)}`;
  const built = await api("POST", "/api/schemas", {
    type: typeName, sourceKind: "any", labelSingular: "built", labelPlural: "builts",
    payloadSchema: { type: "object", required: ["plan"], additionalProperties: false, properties: { plan: { enum: ["free", "pro"] }, seats: { type: "integer", minimum: 1 } } },
  });
  const good = await post("/collect", JSON.stringify({ ...makeEvent("built"), type: typeName, payload: { plan: "pro", seats: 3 } }));
  const extra = await post("/collect", JSON.stringify({ ...makeEvent("built"), type: typeName, payload: { plan: "pro", colour: "red" } }));
  check("a builder-made rule takes effect at once: good event 201, extra field 400", built.status === 201 && good.status === 201 && extra.status === 400, { built: built.status, good: good.status, extra: extra.status });
  await api("POST", "/api/schemas", { type: typeName, sourceKind: "any", labelSingular: "built", labelPlural: "builts", active: false, payloadSchema: { type: "object" } });

  const packs = (await getJson("/api/packs")).packs as { name: string }[];
  check("the templates are listed", ["online-shop", "app-onboarding", "msil-orbit"].every((n) => packs.some((p) => p.name === n)), packs.map((p) => p.name));
  const DEV = { "X-Orbit-Space": "smoke/dev" };
  const apply = async () => {
    const r = await fetch(`${baseUrl}/api/packs/online-shop/apply`, { method: "POST", headers: DEV });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  const once = await apply();
  const twice = await apply();
  check("a template applies to a sandbox, and again without trouble", once.status === 200 && twice.status === 200, [once.body.summary, twice.body]);
  const devJourneys = (await (await fetch(`${baseUrl}/api/journeys`, { headers: DEV })).json()) as { journeys: { name: string; status: string }[] };
  const basket = devJourneys.journeys.find((j) => j.name === "Abandoned basket");
  check("a template's journeys arrive as drafts", basket?.status === "draft", basket);
  const setup = await getJson("/api/setup");
  check("GET /api/setup counts the sandbox's setup", typeof setup.sources === "number" && Array.isArray(setup.websites), setup);
}

// The web SDK's batch route and the SDK files themselves.
async function checkBatchAndSdk(): Promise<void> {
  const now = new Date().toISOString();
  const good = { ...makeEvent("batch-good") };
  delete (good as { sentAt?: string }).sentAt;
  const unknown = { eventId: randomUUID(), visitorId: randomUUID(), type: "no.such_type", timestamp: now, payload: {} };
  const broken = { eventId: randomUUID(), type: "smoke.test", timestamp: now, payload: {} }; // no visitorId
  const body = JSON.stringify({ sentAt: now, sdk: "web/smoke", events: [good, unknown, broken] });
  const send = (text: string, contentType: string, query = `?k=${SMOKE_WEB_KEY}`) =>
    realFetch(`${baseUrl}/collect/batch${query}`, { method: "POST", headers: { "Content-Type": contentType }, body: text });
  const first = await send(body, "text/plain");
  const answer = (await first.json()) as { stored: number; refused: number; results: { status: number; code?: string }[] };
  const codes = answer.results?.map((r) => r.code ?? r.status);
  check("a batch (text/plain, key in ?k=) answers each event in order: stored, unknown type, bad envelope", first.status === 200 && answer.stored === 1 && answer.refused === 2 && codes?.[0] === 201 && codes?.[1] === "UNKNOWN_EVENT_TYPE" && codes?.[2] === "INVALID_EVENT", { status: first.status, codes });
  const again = (await (await send(body, "application/json")).json()) as { duplicates: number; results: { status: number }[] };
  check("sending the same batch again stores nothing twice (200 per event)", again.duplicates === 1 && again.results?.[0]?.status === 200, again);
  const status = await getJson("/api/sources/smoke-prod-web/status");
  const refusedHere = (status.rejected as { code: string }[]).some((r) => r.code === "UNKNOWN_EVENT_TYPE");
  check("events refused inside a batch are kept with their source", refusedHere, status.rejected);

  const noKey = await send(body, "text/plain", "");
  check("a batch without a key is refused (401)", noKey.status === 401, noKey.status);
  const many = JSON.stringify({ sentAt: now, events: Array.from({ length: 51 }, () => good) });
  const tooMany = await send(many, "text/plain");
  check("a batch of more than 50 events is refused (400)", tooMany.status === 400, tooMany.status);
  const plainSingle = await realFetch(`${baseUrl}/collect`, { method: "POST", headers: { "Content-Type": "text/plain", "X-Orbit-Key": SMOKE_WEB_KEY }, body: JSON.stringify(makeEvent("plain")) });
  check("text/plain is only accepted by the batch route (415 on /collect)", plainSingle.status === 415, plainSingle.status);
  const preflight = await realFetch(`${baseUrl}/collect/batch`, { method: "OPTIONS", headers: { Origin: "http://localhost:3001", "Access-Control-Request-Method": "POST" } });
  check("an allowed website may send batches as JSON too (preflight)", preflight.status === 204 && preflight.headers.get("access-control-allow-origin") === "http://localhost:3001", preflight.status);

  const sdk = await realFetch(`${baseUrl}/sdk/v1/orbit.js`);
  const sdkText = await sdk.text();
  const alias = await (await realFetch(`${baseUrl}/orbit.js`)).text();
  check("the SDK is served at /sdk/v1/orbit.js, cached 5 minutes", sdk.status === 200 && /VERSION = "1\.\d+\.\d+"/.test(sdkText) && sdk.headers.get("cache-control") === "public, max-age=300", sdk.headers.get("cache-control"));
  check("the /orbit.js address serves the same SDK", alias === sdkText, alias.length);
}

// The packaged app kit (packages/sdk), against the real collector: signals
// queue, go in a batch with the kit's key, are stored under one device code,
// and a refused one comes back with its reason.
async function checkPackagedSdk(): Promise<void> {
  const marker = `sdk-${randomUUID()}`;
  const notices: Notice[] = [];
  const orbit = createClient({ key: SMOKE_WEB_KEY, url: baseUrl, sdk: "smoke/0", gatherMs: 1 });
  orbit.on((n) => notices.push(n));
  orbit.track("smoke.test", { marker });
  orbit.consent(true);
  orbit.identify({ employeeId: testCustomer() });
  orbit.track("smoke.test", { marker, email: "someone@example.com" });
  orbit.track("no.such_type", { marker });
  await orbit.ready();
  await new Promise((r) => setTimeout(r, 20));
  await orbit.flush();
  const kinds = notices.map((n) => n.kind);
  check("the SDK sends nothing before consent", kinds[0] === "dropped", kinds);
  const delivered = notices.filter((n) => n.kind === "delivered");
  const rejected = notices.find((n) => n.kind === "rejected");
  check("the SDK delivers its signals to the collector (201)", delivered.length === 2 && orbit.pending() === 0, kinds);
  check("a signal the collector refuses comes back with its reason", rejected?.kind === "rejected" && rejected.code === "UNKNOWN_EVENT_TYPE", rejected);
  const listed = (await getJson("/api/events?limit=50")).events as { visitorId?: string; payload: { marker?: string; email?: string } }[];
  const mine = listed.filter((e) => e.payload.marker === marker);
  check("the SDK's signal is stored once, without the email it was given", mine.length === 1 && mine[0]!.payload.email === undefined, mine);
  orbit.stop();
}

// CSV imports, in the smoke workspace's dev sandbox (it has the shop types).
async function checkImports(): Promise<void> {
  const DEV = { "X-Orbit-Space": "smoke/dev", "Content-Type": "application/json" };
  const call = async (path: string, body: unknown) => {
    const r = await fetch(`${baseUrl}${path}`, { method: "POST", headers: DEV, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const tag = randomUUID().slice(0, 6);
  const csv = [
    "orderId,customer_id,value,currency,timestamp",
    `A-${tag}-1,PF-9101,90,GBP,2026-11-02T10:00:00Z`,
    `A-${tag}-2,PF-9102,12.5,GBP,2026-11-03`,
    `"A-${tag},3",PF-9103,20,GBP,2026-11-04`, // the quoted comma stays in the cell, so orderId fails its rule
    `A-${tag}-4,,20,GBP,2026-11-04`,
    `A-${tag}-5,PF-9105,lots,GBP,2026-11-04`,
    `A-${tag}-6,PF-9106,20,GBP,2999-01-01`,
  ].join("\r\n");
  const preview = await call("/api/imports/preview", { csv, eventType: "order.completed", fileName: "smoke.csv" });
  const mapping = preview.body.mapping as { customerId: string; timestamp: string; idColumn: string; fields: Record<string, string> };
  check("an import guesses columns by name (customer, time, row ID, fields)", mapping?.customerId === "customer_id" && mapping.timestamp === "timestamp" && mapping.idColumn === "orderId" && mapping.fields.value === "value", mapping);
  const codes = (preview.body.problems as { row: number; code: string }[] | undefined)?.map((p) => `${p.row}:${p.code}`);
  check("the dry run refuses bad rows with their row number and reason", preview.body.total === 6 && preview.body.ready === 2 && JSON.stringify(codes) === JSON.stringify(["4:INVALID_PAYLOAD", "5:INVALID_CUSTOMER_ID", "6:INVALID_PAYLOAD", "7:INVALID_TIME"]), { ready: preview.body.ready, codes });
  const run = await call("/api/imports", { csv, eventType: "order.completed", fileName: "smoke.csv", mapping });
  const again = await call("/api/imports", { csv, eventType: "order.completed", fileName: "smoke.csv", mapping });
  check("an import stores the good rows; importing the same file again stores nothing twice", run.status === 201 && run.body.stored === 2 && again.body.stored === 0 && again.body.duplicates === 2, [run.body.stored, again.body]);
  const history = (await (await fetch(`${baseUrl}/api/imports`, { headers: DEV })).json()) as { imports: { id: string; refused: number }[] };
  check("past imports are listed with their counts", history.imports.some((i) => i.id === run.body.id && i.refused === 4), history.imports[0]);
  const wrongType = await call("/api/imports/preview", { csv, eventType: "no.such_type" });
  const broken = await call("/api/imports/preview", { csv: 'a,b\n"never closed,1', eventType: "order.completed" });
  check("an unknown event type or broken CSV is refused (400)", wrongType.status === 400 && broken.status === 400 && (broken.body.error as { code: string }).code === "INVALID_CSV", [wrongType.body, broken.body]);
  const rotate = await fetch(`${baseUrl}/api/sources/csv-import/rotate`, { method: "POST", headers: DEV });
  check("the built-in imports source can't be given a key (400)", rotate.status === 400, rotate.status);
}

// Destinations: a little webhook receiver on this machine (allowed locally,
// never in production), an audience sent to it, signed and checked.
async function checkDestinations(): Promise<void> {
  type Received = { headers: Record<string, string | string[] | undefined>; body: string };
  const received: Received[] = [];
  let answer = 200;
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => { received.push({ headers: req.headers, body }); res.writeHead(answer).end(); });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const port = (receiver.address() as { port: number }).port;
  try {
    for (const [url, why] of [["http://example.com/hook", "not https"], ["https://10.1.2.3/hook", "private"], ["https://169.254.169.254/latest", "metadata"], ["https://user:pw@example.com/", "password"]]) {
      const refused = await api("POST", "/api/destinations", { name: `Smoke bad ${randomUUID().slice(0, 4)}`, url });
      check(`a destination address is refused (${why})`, refused.status === 400 && (refused.body.error as { code?: string })?.code === "INVALID_URL", refused.body);
    }

    // Someone with two attributes, in a fresh audience.
    const tag = randomUUID().slice(0, 6);
    const srvKey = `orbit_smoke_dst_${tag}`;
    await api("POST", "/api/sources", { id: `smoke-dst-${tag}`, name: "Smoke destinations", kind: "server", writeKey: srvKey });
    const customer = testCustomer();
    const before = new Date();
    await post("/collect/server", JSON.stringify({
      eventId: randomUUID(), customerId: customer, type: "profile.updated", timestamp: new Date().toISOString(),
      payload: { tier: `dst-${tag}`, city: "=HYPERLINK(\"http://evil\")" },
    }), { "X-Orbit-Key": srvKey });
    await lookupAfterRebuild(customer, before);
    const seg = await api("POST", "/api/segments", { name: `Smoke dest ${tag}`, rule: { all: [{ kind: "attribute_equals", key: "tier", value: `dst-${tag}` }] } });
    const segId = (seg.body.segment as { id: string } | undefined)?.id ?? (seg.body.id as string);
    await api("POST", "/api/segments/evaluate", {});

    const created = await api("POST", "/api/destinations", { name: `Smoke hook ${tag}`, url: `http://127.0.0.1:${port}/hook`, attributes: ["tier"] });
    const id = created.body.id as string;
    const secret = created.body.secret as string;
    check("a destination is created and its signing secret given once (201)", created.status === 201 && /^whsec_/.test(secret ?? ""), created.body);
    const listed = (await getJson("/api/destinations")).destinations as { id: string; secret?: string }[];
    check("the secret is never listed again", listed.some((d) => d.id === id) && listed.every((d) => d.secret === undefined), listed.length);

    const link = await api("POST", `/api/destinations/${id}/audiences`, { segmentId: segId });
    check("linking an audience queues everyone already in it", link.status === 201 && link.body.queued === 1, link.body);
    const deadline = Date.now() + 15_000;
    while (!received.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 300));
    const delivery = received[0];
    const ts = String(delivery?.headers["x-orbit-timestamp"] ?? "");
    const expected = `v1=${createHmac("sha256", secret).update(`${ts}.${delivery?.body ?? ""}`).digest("hex")}`;
    check("the change arrives within a few seconds, with a signature the receiver can check", Boolean(delivery) && delivery!.headers["x-orbit-signature"] === expected, delivery?.headers);
    const payload = delivery ? JSON.parse(delivery.body) as { type: string; changes: { change: string; person: { id: string; customerId: string; attributes: Record<string, unknown> } }[] } : null;
    const change = payload?.changes[0];
    check("it says who entered, with only the attributes asked for", payload?.type === "audience.changes" && change?.change === "entered" && change.person.customerId === customer && change.person.attributes.tier === `dst-${tag}` && !("city" in change.person.attributes), change);

    answer = 503;
    const failed = await api("POST", `/api/destinations/${id}/test`);
    answer = 200;
    const passed = await api("POST", `/api/destinations/${id}/test`);
    check("a test delivery reports the receiver's answer (503, then 200)", failed.body.ok === false && failed.body.error === "answered 503" && passed.body.ok === true, [failed.body, passed.body]);
    const history = (await getJson(`/api/destinations/${id}/deliveries`)).deliveries as { kind: string; ok: boolean }[];
    check("every delivery is listed", history.length >= 3 && history.filter((h) => h.kind === "test").length === 2, history.length);

    // The same audience as a file. The formula-looking city must stay text.
    const csv = await realFetch(`${baseUrl}/api/segments/${segId}/members.csv`, { headers: { "X-Orbit-Space": "smoke/prod" } });
    const text = await csv.text();
    check("an audience downloads as CSV with its attributes", csv.status === 200 && (csv.headers.get("content-type") ?? "").startsWith("text/csv") && text.startsWith("personId,customerId,inAudienceSince") && text.includes(customer), text.slice(0, 200));
    check("a cell that looks like a formula is kept as text (CSV injection)", text.includes(`"'=HYPERLINK(""http://evil"")"`) && toCsv([["+1"]]) === "'+1\r\n", text.split("\r\n")[1]);
    const audit = (await getJson("/api/admin/audit?workspace=smoke&limit=20")).entries as { path: string }[];
    check("downloading people is written to the audit log", audit.some((e) => e.path === `/api/segments/${segId}/members.csv`), audit.slice(0, 3));

    await api("DELETE", `/api/destinations/${id}`);
    await api("DELETE", `/api/segments/${segId}`);
    await fetch(`${baseUrl}/api/profiles/${encodeURIComponent(customer)}`, { method: "DELETE" });
  } finally {
    receiver.close();
  }
}

async function main(): Promise<void> {
  await signIn();
  // A fresh marker per run, so an event from an earlier run can't fool us.
  const marker = `smoke-${randomUUID()}`;
  const event = makeEvent(marker);
  console.log(`marker ${marker}\n`);

  const first = await post("/collect", JSON.stringify(event));
  check("new event is stored (201)", first.status === 201 && first.body.duplicate === false, first);

  const replay = await post("/collect", JSON.stringify(event));
  check("same eventId again is a duplicate (200)", replay.status === 200 && replay.body.duplicate === true, replay);

  const listed = (await getJson("/api/events?limit=20")).events as { payload: { marker?: string } }[];
  const copies = listed.filter((row) => row.payload.marker === marker).length;
  check("event appears in /api/events exactly once", copies === 1, { copies });

  const testOnly = (await getJson("/api/events?limit=20&traffic=test")).events as { isTest: boolean; payload: { marker?: string } }[];
  check("the stream can show only test events", testOnly.every((e) => e.isTest) && testOnly.some((e) => e.payload.marker === marker), testOnly.length);
  const realOnly = (await getJson("/api/events?limit=20&traffic=real")).events as { isTest: boolean }[];
  check("the stream can show only real events", realOnly.every((e) => !e.isTest), realOnly.length);
  const badTraffic = await api("GET", "/api/events?traffic=both");
  check("/api/events?traffic=both answers 400", badTraffic.status === 400, badTraffic.body);

  const brokenBody = `{"type": "smoke.test", "payload": {"marker": "${marker}"`;
  const malformed = await post("/collect", brokenBody);
  check("malformed JSON answers 400 INVALID_JSON", malformed.status === 400 && errorCode(malformed) === "INVALID_JSON", malformed);

  const unknown = await post("/collect", JSON.stringify({ ...makeEvent(marker), type: "smoke.unknown" }));
  check("unknown type answers 400 UNKNOWN_EVENT_TYPE", unknown.status === 400 && errorCode(unknown) === "UNKNOWN_EVENT_TYPE", unknown);

  const badPayload = await post("/collect", JSON.stringify({ ...makeEvent(marker), payload: { wrong: 1 } }));
  check("payload not matching schema answers 400 INVALID_PAYLOAD", badPayload.status === 400 && errorCode(badPayload) === "INVALID_PAYLOAD", badPayload);

  const rejected = (await getJson("/api/rejected?limit=20")).rejected as { rawBody: string }[];
  const kept = rejected.some((row) => row.rawBody === brokenBody);
  check("malformed body is kept in rejected records", kept, { kept });

  await checkIdentity(marker);
  await checkProfiles();
  await checkReports();
  await checkSegments();
  await checkOffers();
  await checkJourneys();
  await checkConsole();
  await checkGoLive();
  await checkDynamicSchemasAndSources();
  await checkOfferWizard();
  await checkAnalysisTools();
  await checkJourneyBranchesAndGoals();
  await checkWorkspaceIsolation();
  await checkPeopleAndRoles();
  await checkConnect();
  await checkBatchAndSdk();
  await checkPackagedSdk();
  await checkImports();
  await checkDestinations();
  await checkServerEventsAndTaskMetrics();

  const preflight = await fetch(`${baseUrl}/collect`, {
    method: "OPTIONS",
    headers: { Origin: siteOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type, x-orbit-key" },
  });
  const allowOrigin = preflight.headers.get("access-control-allow-origin");
  const allowHeaders = (preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase();
  check(`CORS preflight allows ${siteOrigin} and X-Orbit-Key`, preflight.status === 204 && allowOrigin === siteOrigin && allowHeaders.includes("x-orbit-key"), { status: preflight.status, allowOrigin, allowHeaders });

  console.log(failures === 0 ? "\nSMOKE PASSED" : `\nSMOKE FAILED (${failures} check${failures === 1 ? "" : "s"})`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("SMOKE FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
