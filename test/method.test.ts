// Checks what the method editor relies on: which changes are refused, and
// the number a console edit gets. No database needed: npm test

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compareVersions, methodProblem, nextVersion, type Method } from "../src/ex/method.ts";

const method = JSON.parse(readFileSync(new URL("../methods/msil.json", import.meta.url), "utf8")) as Method;
const edit = (change: (m: Method) => void) => { const m = structuredClone(method); change(m); return methodProblem(m); };

test("versions compare as numbers, and an edit takes the next one", () => {
  assert.ok(compareVersions("2.10", "2.9") > 0);
  assert.ok(compareVersions("3.0", "2.99") > 0);
  assert.equal(compareVersions("2.0", "2.0"), 0);
  assert.equal(nextVersion(["2.0"]), "2.1");
  assert.equal(nextVersion(["1.0", "2.9", "2.0"]), "2.10");
  assert.equal(nextVersion([]), "1.1");
});

test("a new task with a fair promise is accepted", () => {
  assert.equal(edit((m) => m.journeys.find((j) => j.id === "learning")!.transactions.push({ task: "enrol_course", name: "Enrol on a course", system: "eGurukul", promise: { steps: 6, minutes: 3 }, basis: "proposed" })), null);
  // A task with no promises yet is allowed: it is counted, and only its F checks apply.
  assert.equal(edit((m) => m.journeys[0]!.transactions.push({ task: "new.thing-2", name: "New thing", system: "", promise: {}, basis: "concept" })), null);
});

test("slips are refused with a reason", () => {
  assert.match(edit((m) => { m.journeys[1]!.transactions.push(structuredClone(m.journeys[0]!.transactions[0]!)); })!, /appears twice/);
  assert.match(edit((m) => { m.journeys[1]!.id = m.journeys[0]!.id; })!, /two journeys have the id/);
  assert.match(edit((m) => { m.journeys[0]!.id = "Pay and finances"; })!, /lower case letters/);
  assert.match(edit((m) => { m.journeys[0]!.name = " "; })!, /needs a name/);
  assert.match(edit((m) => { m.journeys[0]!.transactions[0]!.task = "View Payslip"; })!, /as the app sends it/);
  assert.match(edit((m) => { m.journeys[0]!.transactions[0]!.name = ""; })!, /needs a name/);
  assert.match(edit((m) => { m.journeys[0]!.transactions[0]!.promise.minutes = 9000; })!, /almost certainly a slip/);
  assert.match(edit((m) => { m.journeys[0]!.transactions[0]!.promise.steps = -1; })!, /0 or more/);
  assert.match(edit((m) => { m.status = "draft" as never; })!, /provisional or approved/);
});
