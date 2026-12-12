// The kit's core, with a fake network and a fake clock. Each test is one
// promise the kit makes to the app or to the employee.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, errorCodeOf, memoryStorage, scrub, type IncomingResponse, type Notice, type OutgoingRequest, type QueuedEvent } from "../src/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A server that answers every batch with "stored", unless told otherwise.
function fakeServer(answer?: (events: QueuedEvent[], request: OutgoingRequest) => IncomingResponse) {
  const requests: OutgoingRequest[] = [];
  const received: QueuedEvent[] = [];
  const transport = async (request: OutgoingRequest): Promise<IncomingResponse> => {
    requests.push(request);
    if (request.method === "GET") return answer ? answer([], request) : { status: 200, body: { placement: "home-nudge", offer: null } };
    const events = (JSON.parse(request.body!) as { events: QueuedEvent[] }).events;
    const reply = answer?.(events, request) ?? { status: 200, body: { results: events.map((e) => ({ eventId: e.eventId, status: 201 })) } };
    if (reply.status === 200) {
      const results = (reply.body as { results: { status: number }[] }).results;
      events.forEach((e, i) => { if (results[i]?.status === 201) received.push(e); });
    }
    return reply;
  };
  return { transport, requests, received };
}

const setup = (extra: Partial<Parameters<typeof createClient>[0]> = {}) => {
  const server = fakeServer();
  const storage = memoryStorage();
  const client = createClient({ key: "test_key", url: "https://ex.test/", sdk: "test/0", storage, transport: server.transport, gatherMs: 1, firstRetryMs: 5, maxRetryMs: 20, ...extra });
  return { client, server, storage };
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("nothing is queued or sent before the employee agrees", async () => {
  const { client, server } = setup();
  const notices: Notice[] = [];
  client.on((n) => notices.push(n));
  client.screen("Home");
  await client.flush();
  assert.equal(server.requests.length, 0);
  assert.equal(client.pending(), 0);
  assert.deepEqual(notices.map((n) => n.kind), ["dropped"]);
});

test("after consent, signals go in one batch with the key, the kit's name and the collector's envelope", async () => {
  const { client, server } = setup();
  client.consent(true);
  client.screen("Home");
  client.track("search.submitted", { resultCount: 3 });
  await client.flush();
  assert.equal(server.requests.length, 1);
  const [request] = server.requests;
  assert.equal(request!.url, "https://ex.test/collect/batch");
  assert.equal(request!.headers["X-Orbit-Key"], "test_key");
  const body = JSON.parse(request!.body!);
  assert.equal(body.sdk, "test/0");
  assert.ok(!Number.isNaN(Date.parse(body.sentAt)));
  assert.deepEqual(body.events.map((e: QueuedEvent) => e.type), ["screen.viewed", "search.submitted"]);
  for (const e of body.events) {
    assert.match(e.eventId, UUID);
    assert.match(e.visitorId, UUID);
    assert.deepEqual(Object.keys(e).sort(), ["eventId", "payload", "timestamp", "type", "visitorId"]);
  }
  assert.equal(client.pending(), 0);
});

test("a task counts taps and only the time the app is on screen", async () => {
  let clock = 1_000_000;
  const { client, server } = setup({ now: () => clock });
  client.consent(true);
  const run = client.startTask("apply_leave", { firstStep: "choose_dates" });
  run.click(); run.click();
  clock += 30_000;
  client.lifecycle("background");
  clock += 600_000; // ten minutes away
  client.lifecycle("active");
  clock += 15_000;
  run.click();
  run.complete({ switches: 1 });
  await client.ready();
  await wait(5);
  await client.flush();
  const done = server.received.find((e) => e.type === "task.completed")!;
  assert.deepEqual(done.payload, { task: "apply_leave", taskRunId: run.id, clicks: 3, ms: 45_000, switches: 1 });
  const started = server.received.find((e) => e.type === "task.started")!;
  assert.equal(started.payload.taskRunId, run.id);
});

test("a task stays within the collector's limits, and ends once", async () => {
  let clock = 0;
  const { client, server } = setup({ now: () => clock });
  client.consent(true);
  const run = client.startTask("withdraw_pf");
  for (let i = 0; i < 600; i++) run.click();
  clock += 5 * 3_600_000;
  run.abandon("upload");
  run.complete();
  await client.ready();
  await wait(5);
  await client.flush();
  const ends = server.received.filter((e) => e.type.startsWith("task.") && e.type !== "task.started");
  assert.equal(ends.length, 1);
  assert.deepEqual(ends[0]!.payload, { task: "withdraw_pf", taskRunId: run.id, clicks: 500, ms: 3_600_000, atStep: "upload" });
});

test("with no answer, signals stay queued and go when the server is back", async () => {
  let up = false;
  const server = fakeServer((events) => (up ? { status: 200, body: { results: events.map(() => ({ status: 201 })) } } : { status: 0, body: null }));
  const notices: Notice[] = [];
  const client = createClient({ key: "k", url: "https://ex.test", sdk: "t", transport: server.transport, gatherMs: 1, firstRetryMs: 10, maxRetryMs: 20 });
  client.on((n) => notices.push(n));
  client.consent(true);
  client.screen("Inbox");
  await client.ready();
  await wait(5);
  assert.equal(client.pending(), 1);
  assert.ok(notices.some((n) => n.kind === "retrying"));
  up = true;
  await wait(60);
  assert.equal(client.pending(), 0);
  assert.equal(server.received.length, 1);
  client.stop();
});

test("a refused signal is dropped with the reason; a failed one is tried again", async () => {
  let round = 0;
  const server = fakeServer((events) => {
    round += 1;
    const results = events.map((e) => (e.type === "bad.type" ? { status: 400, code: "UNKNOWN_EVENT_TYPE", message: "unknown event type" } : round === 1 ? { status: 503 } : { status: 201 }));
    return { status: 200, body: { results } };
  });
  const notices: Notice[] = [];
  const client = createClient({ key: "k", url: "https://ex.test", sdk: "t", transport: server.transport, gatherMs: 1, firstRetryMs: 5, maxRetryMs: 10 });
  client.on((n) => notices.push(n));
  client.consent(true);
  client.track("bad.type", {});
  client.screen("Home");
  await client.ready();
  await wait(60);
  const rejected = notices.find((n) => n.kind === "rejected");
  assert.equal(rejected?.kind === "rejected" && rejected.code, "UNKNOWN_EVENT_TYPE");
  assert.deepEqual(server.received.map((e) => e.type), ["screen.viewed"]);
  assert.equal(client.pending(), 0);
  client.stop();
});

test("signals survive the app closing before they are sent", async () => {
  const storage = memoryStorage();
  const offline = fakeServer(() => ({ status: 0, body: null }));
  const first = createClient({ key: "k", url: "https://ex.test", sdk: "t", storage, transport: offline.transport, gatherMs: 1, firstRetryMs: 10_000 });
  first.consent(true);
  first.screen("Payslip");
  await first.ready();
  await wait(5);
  first.stop();
  // The app opens again later, online.
  const online = fakeServer();
  const second = createClient({ key: "k", url: "https://ex.test", sdk: "t", storage, transport: online.transport, gatherMs: 1 });
  await second.ready();
  assert.equal(second.consentState(), "granted");
  await wait(5);
  await second.flush();
  assert.deepEqual(online.received.map((e) => e.type), ["screen.viewed"]);
});

test("saying no clears the queue and the device code", async () => {
  const { client, storage } = setup({ transport: fakeServer(() => ({ status: 0, body: null })).transport, firstRetryMs: 10_000 });
  client.consent(true);
  client.screen("Home");
  await client.ready();
  await wait(5);
  assert.ok(await storage.getItem("orbit.exp.visitor"));
  client.consent(false);
  await wait(5);
  assert.equal(client.pending(), 0);
  assert.equal(await storage.getItem("orbit.exp.visitor"), null);
  assert.equal(await storage.getItem("orbit.exp.queue"), null);
  assert.equal(client.consentState(), "denied");
  client.stop();
});

test("signing out gives the next person a new device code", async () => {
  const { client, server } = setup();
  client.consent(true);
  client.identify({ employeeId: "TEST-1001" });
  await client.flush();
  await client.ready(); await wait(5); await client.flush();
  client.reset();
  client.identify({ employeeId: "TEST-1002" });
  await wait(5); await client.flush();
  const [a, b] = server.received.filter((e) => e.type === "user.identified");
  assert.notEqual(a!.visitorId, b!.visitorId);
});

test("identify sends the employee ID and only valid work facts", async () => {
  const { client, server } = setup();
  const notices: Notice[] = [];
  client.on((n) => notices.push(n));
  client.consent(true);
  client.identify({ employeeId: "  100234 ", persona: "shop_floor", locationId: "manesar", language: "hi", joinedOn: "last year", shiftCode: "A" });
  client.identify({ employeeId: "Asha Rao" });
  await client.ready(); await wait(5); await client.flush();
  assert.deepEqual(server.received.map((e) => [e.type, e.payload]), [
    ["user.identified", { customerId: "100234" }],
    ["profile.updated", { persona: "shop_floor", locationId: "manesar", shiftCode: "A", language: "hi" }],
  ]);
  assert.ok(notices.some((n) => n.kind === "dropped" && n.reason === "invalid"));
});

test("personal details are removed before a signal is queued", () => {
  const { clean, removed } = scrub({ screen: "Profile", email: "a@b.com", note: "call me", contact: "+91 98765 43210", taskRunId: "3f9a2c71-1234-4123-8123-123456789012", form: { amount: 5000, step: "review" }, gone: undefined });
  assert.deepEqual(clean, { screen: "Profile", taskRunId: "3f9a2c71-1234-4123-8123-123456789012", form: { step: "review" } });
  assert.deepEqual(removed.sort(), ["contact", "email", "form.amount", "note"]);
});

test("only an error's code is sent, never its message", () => {
  assert.equal(errorCodeOf({ code: "leave_balance_low", message: "Asha has 2 days" }), "leave_balance_low");
  assert.equal(errorCodeOf(new Error("Payment of 40,000 failed")), "unexpected");
  assert.equal(errorCodeOf("network_down"), "network_down");
});

test("decide asks for a nudge only with consent, and records what was shown", async () => {
  const offer = { id: "o1", headline: "3 requests waiting", body: "Approve them now", ctaLabel: "Open", ctaTarget: "/inbox" };
  const server = fakeServer((events, request) => (request.method === "GET" ? { status: 200, body: { placement: "home-nudge", offer, reason: "Shown to everyone" } } : { status: 200, body: { results: events.map(() => ({ status: 201 })) } }));
  const client = createClient({ key: "k", url: "https://ex.test", sdk: "t", transport: server.transport, gatherMs: 1 });
  assert.equal(await client.decide("home-nudge"), null);
  client.consent(true);
  const decision = await client.decide("home-nudge");
  assert.equal(decision?.offer?.id, "o1");
  assert.match(server.requests[0]!.url, /^https:\/\/ex\.test\/api\/decide\?visitorId=[0-9a-f-]{36}&placement=home-nudge$/);
  assert.equal(await client.decide("Home Nudge"), null);
  client.nudgeShown(decision);
  client.nudgeClicked(decision);
  await wait(5); await client.flush();
  assert.deepEqual(server.received.map((e) => [e.type, e.payload]), [
    ["nudge.displayed", { placement: "home-nudge", nudgeId: "o1" }],
    ["nudge.clicked", { placement: "home-nudge", nudgeId: "o1" }],
  ]);
});

test("a task slot begins on open and counts closing the screen unfinished as giving up", async () => {
  const { client, server } = setup();
  client.consent(true);
  const slot = client.taskSlot("claim_expense", "details");
  const close = slot.open(true);
  await wait(5);
  slot.touch("receipt");
  close();
  await client.ready(); await wait(5); await client.flush();
  assert.deepEqual(server.received.map((e) => e.type), ["task.started", "task.abandoned"]);
  assert.equal(server.received[1]!.payload.atStep, "receipt");
});

test("web pages send the key in the address, as plain text", async () => {
  const { client, server } = setup({ simpleRequests: true });
  client.consent(true);
  client.screen("Home");
  await client.ready(); await wait(5); await client.flush();
  assert.equal(server.requests[0]!.url, "https://ex.test/collect/batch?k=test_key");
  assert.equal(server.requests[0]!.headers["Content-Type"], "text/plain");
  assert.equal(server.requests[0]!.headers["X-Orbit-Key"], undefined);
});
