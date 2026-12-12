// The app kit (packages/sdk) and the collector must agree. Every kind of
// signal the kit makes is checked here against the collector's own envelope
// check and against MSIL's signal shapes in the pack, so a change on either
// side that would get phone signals refused fails this test first.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Ajv } from "ajv";
import addFormatsModule from "ajv-formats";
import { createClient, memoryStorage, type IncomingResponse, type OutgoingRequest, type QueuedEvent } from "../packages/sdk/src/index.ts";
import { batchEventProblem } from "../src/schemas.ts";

const pack = JSON.parse(readFileSync(new URL("../packs/msil-orbit.json", import.meta.url), "utf8")) as { schemas: { type: string; payloadSchema: object }[] };
const ajv = new Ajv({ allErrors: true });
(addFormatsModule as unknown as (a: Ajv) => void)(ajv);
const shapes = new Map(pack.schemas.map((s) => [s.type, ajv.compile(s.payloadSchema)]));
// Built into the platform rather than the pack.
const BUILT_IN = new Set(["user.identified"]);

test("every signal the kit sends passes the collector's checks", async () => {
  let clock = Date.parse("2026-12-11T09:00:00Z");
  const sent: QueuedEvent[] = [];
  const transport = async (request: OutgoingRequest): Promise<IncomingResponse> => {
    if (request.method === "GET") return { status: 200, body: { placement: "home-nudge", offer: { id: "o1", headline: "h", body: "b", ctaLabel: "c", ctaTarget: "/x" } } };
    const events = (JSON.parse(request.body!) as { events: QueuedEvent[] }).events;
    sent.push(...events);
    return { status: 200, body: { results: events.map(() => ({ status: 201 })) } };
  };
  const orbit = createClient({ key: "k", url: "https://ex.test", sdk: "contract", storage: memoryStorage(), transport, gatherMs: 1, now: () => clock });
  orbit.consent(true);
  orbit.identify({ employeeId: "TEST-1", persona: "shop_floor", locationId: "manesar", shiftCode: "A", grade: "L3", language: "hi", joinedOn: "2024-04-01" });
  orbit.screen("Home", { referrerScreen: "Inbox" });
  const leave = orbit.startTask("apply_leave", { firstStep: "choose_dates" });
  leave.click();
  clock += 2 * 3_600_000; // longer than the collector allows: the kit caps it
  leave.error({ code: "balance_low" });
  leave.complete({ switches: 2 });
  leave.rate({ helpful: true, rating: 4 });
  const pf = orbit.startTask("withdraw_pf");
  pf.abandon("upload_proof");
  orbit.error(new Error("boom"), { screen: "Payslip" });
  orbit.track("search.submitted", { resultCount: 4 });
  orbit.track("approval.decided", { source: "leave", action: "approve", undone: false });
  orbit.track("experiment.exposed", { experimentKey: "new-inbox", variant: "treatment" });
  orbit.track("flow.step", { flow: "onboarding", step: "documents" });
  const decision = await orbit.decide("home-nudge");
  orbit.nudgeShown(decision);
  orbit.nudgeClicked(decision);
  await orbit.ready();
  await new Promise((r) => setTimeout(r, 5));
  await orbit.flush();

  const types = new Set(sent.map((e) => e.type));
  for (const type of ["user.identified", "profile.updated", "screen.viewed", "task.started", "task.completed", "task.abandoned", "error.shown", "pulse.answered", "nudge.displayed", "nudge.clicked"]) {
    assert.ok(types.has(type), `the kit sent no ${type}`);
  }
  for (const event of sent) {
    assert.equal(batchEventProblem(event), null, `${event.type}: envelope refused`);
    if (BUILT_IN.has(event.type)) continue;
    const check = shapes.get(event.type);
    assert.ok(check, `${event.type} is not in the pack, so the collector would refuse it`);
    assert.ok(check!(event.payload), `${event.type}: ${ajv.errorsText(check!.errors)} ${JSON.stringify(event.payload)}`);
  }
});
