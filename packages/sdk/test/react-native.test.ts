// The React Native entry, with React Native's AppState faked (test/stubs): the kit must
// pause task clocks when the app leaves the screen and send what is queued.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingResponse, OutgoingRequest, QueuedEvent } from "../src/index.ts";

let listener: ((state: string) => void) | null = null;
const AppState = {
  currentState: "active",
  addEventListener: (_type: string, fn: (state: string) => void) => {
    listener = fn;
    return { remove: () => { listener = null; } };
  },
};
(globalThis as { __orbitAppState?: unknown }).__orbitAppState = AppState;
const { createOrbit } = await import("../src/react-native.ts");

test("the React Native kit pauses task clocks in the background and sends on the way out", async () => {
  let clock = 0;
  const sent: { request: OutgoingRequest; events: QueuedEvent[] }[] = [];
  const transport = async (request: OutgoingRequest): Promise<IncomingResponse> => {
    const events = (JSON.parse(request.body!) as { events: QueuedEvent[] }).events;
    sent.push({ request, events });
    return { status: 200, body: { results: events.map(() => ({ status: 201 })) } };
  };
  const orbit = createOrbit<"apply_leave">({ key: "orbit_msil_mobile_dev", url: "https://ex.test", transport, now: () => clock, gatherMs: 60_000 });
  orbit.consent(true);
  await orbit.ready();
  const run = orbit.startTask("apply_leave");
  clock += 20_000;
  listener!("inactive");
  await new Promise((r) => setTimeout(r, 5));
  // Leaving the screen sends at once, without waiting for the gather timer.
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]!.request.body!).sdk, "react-native/0.1.0");
  assert.equal(sent[0]!.request.headers["X-Orbit-Key"], "orbit_msil_mobile_dev");
  clock += 300_000;
  listener!("background");
  listener!("active");
  clock += 10_000;
  run.complete();
  await orbit.flush();
  const done = sent.flatMap((s) => s.events).find((e) => e.type === "task.completed")!;
  assert.equal(done.payload.ms, 30_000);
  orbit.stop();
  assert.equal(listener, null);
});
