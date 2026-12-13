// Checks the FLOW rules on small made-up sets of runs. No database
// needed: npm test

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { methodProblem, type Method } from "../src/ex/method.ts";
import { flowGroups, flowOf, flowTask, judge, judgeAll, momentsOf, weakestGroup, wilson, type Instance } from "../src/ex/score.ts";
import { scoreAll } from "../src/ex/report.ts";
import { groupsOnlyCopy } from "../src/ex/guard.ts";

const method = JSON.parse(readFileSync(new URL("../methods/msil.json", import.meta.url), "utf8")) as Method;
const leave = method.journeys.flatMap((j) => j.transactions).find((t) => t.task === "apply_leave")!;
const HOUR = 3_600_000;

// Runs that keep every promise, unless change says otherwise.
function runs(count: number, change: (i: number) => Partial<Instance> = () => ({}), people = count): Instance[] {
  return Array.from({ length: count }, (_, i) => ({
    task: "apply_leave", person: `p${i % people}`, at: i * 48 * HOUR, completed: true, abandoned: false, atStep: null,
    steps: leave.promise.steps!, minutes: leave.promise.minutes!, switches: leave.promise.switches!, errors: 0, errorCode: null, reportsErrors: true,
    outcome: "done", hours: leave.promise.hours!, positive: null, channel: "web", location: "A", persona: "office", language: "en", shift: "G", grade: "L4", ...change(i),
  }));
}
const flow = (rows: Instance[]) => flowTask(judgeAll(rows, method).get("apply_leave") ?? [], leave, method);

test("the shipped method is valid, and unsafe ones are refused", () => {
  assert.equal(methodProblem(method), null);
  assert.match(methodProblem({ ...method, kMin: 3 })!, /at least 10 people/);
  assert.match(methodProblem({ ...method, nMin: 5 })!, /at least 30 moments/);
  const bad = structuredClone(method);
  bad.journeys[0]!.transactions[0]!.promise = { clicks: 3 } as never;
  assert.match(methodProblem(bad)!, /isn't something a task can promise/);
});

test("no moments gives no score, never a default", () => {
  const r = flow([]);
  assert.equal(r.status, "none");
  assert.equal(r.score, null);
});

test("moments that keep every promise all flow", () => {
  const r = flow(runs(40));
  assert.equal(r.score, 100);
  assert.equal(r.delivery, 100);
  assert.equal(r.ease, 100);
});

test("one step over the promise is a miss at L, exactly at it is not", () => {
  const over = judge({ ...runs(1)[0]!, steps: leave.promise.steps! + 1, runs: 1, retried: false }, leave.promise);
  assert.equal(over.checks.steps, false);
  assert.equal(over.first, "L");
  const at = judge({ ...runs(1)[0]!, runs: 1, retried: false }, leave.promise);
  assert.equal(at.first, null);
});

test("a moment is lost once, at the first letter it misses, so losses add up", () => {
  // Every moment misses L (steps) and O (time); half also miss F (an error).
  const rows = runs(40, (i) => ({ steps: 99, minutes: 99, errors: i % 2 ? 1 : 0 }));
  const r = flow(rows);
  assert.equal(r.score, 0);
  assert.equal(r.stages!.F.lost, 20);
  assert.equal(r.stages!.L.lost, 20);
  assert.equal(r.stages!.O.lost, 0);
  const lost = Object.values(r.stages!).reduce((n, s) => n + s.lost, 0);
  assert.equal(lost, r.n! - r.flowed!);
});

test("missing data is never a miss: a check without a reading drops out", () => {
  const r = flow(runs(40, () => ({ steps: null, switches: null })));
  assert.equal(r.score, 100);
  assert.equal(r.checks!.steps.n, 0);
});

test("an app that never reports errors is not treated as error-free", () => {
  const r = flow(runs(40, () => ({ reportsErrors: false })));
  assert.equal(r.checks!.noError.n, 0);
});

test("half a task isn't proof it was light, but already being over the promise is a miss", () => {
  const stopped = { ...runs(1)[0]!, completed: false, abandoned: true, runs: 1, retried: false };
  assert.equal(judge({ ...stopped, steps: 2 }, leave.promise).checks.steps, undefined);
  assert.equal(judge({ ...stopped, steps: 99 }, leave.promise).checks.steps, false);
  assert.equal(judge(stopped, leave.promise).first, "F");
});

test("trying again after giving up is the same moment, and not first time right", () => {
  const first = runs(1, () => ({ completed: false, abandoned: true, steps: 3 }))[0]!;
  const again = { ...first, at: first.at + 2 * HOUR, completed: true, abandoned: false, steps: 4 };
  const moments = momentsOf([first, again], method.retryHours);
  assert.equal(moments.length, 1);
  assert.equal(moments[0]!.retried, true);
  assert.equal(moments[0]!.steps, 7);
  assert.equal(judge(moments[0]!, leave.promise).checks.finished, false);
  // A day later it is a new moment.
  assert.equal(momentsOf([first, { ...again, at: first.at + 30 * HOUR }], method.retryHours).length, 2);
});

test("a request sent back is not right first time", () => {
  const r = flow(runs(40, (i) => ({ outcome: i < 10 ? "sent_back" : "done" })));
  assert.equal(r.score, 75);
  assert.equal(r.stages!.F.lost, 10);
});

test("the person's word wins: rated unhappy never flows", () => {
  const r = flow(runs(40, (i) => ({ positive: i < 4 ? false : i < 20 ? true : null })));
  assert.equal(r.score, 90);
  assert.equal(r.stages!.word.lost, 4);
  assert.equal(r.checks!.notUnhappy.n, 20);
});

test("Delivery is F and O, Ease is L and W", () => {
  // 10 too slow (O), 10 too many steps (L), 20 fine.
  const r = flow(runs(40, (i) => (i < 10 ? { hours: 999 } : i < 20 ? { steps: 99 } : {})));
  assert.equal(r.delivery, 75);
  assert.equal(r.ease, 75);
  assert.equal(r.score, 50);
});

test("fewer than 10 people are never reported, however many moments they had", () => {
  const r = flow(runs(200, () => ({}), 9));
  assert.equal(r.status, "hidden");
  assert.equal(r.score, null);
  assert.equal(r.n, null);
});

test("fewer than 30 moments gives no share yet", () => {
  const r = flow(runs(20));
  assert.equal(r.status, "thin");
  assert.equal(r.score, null);
});

test("the likely range is Wilson's, and always holds the share", () => {
  const [low, high] = wilson(30, 40)!;
  assert.ok(low < 75 && high > 75);
  assert.ok(Math.abs(low - 59.8) < 0.1 && Math.abs(high - 85.8) < 0.1);
  const r = flow(runs(120, (i) => ({ steps: i % 3 ? leave.promise.steps! : 99 })));
  assert.ok(r.ci![0] <= r.score! && r.ci![1] >= r.score!);
});

test("one group having a worse time is named beside the score", () => {
  const rows = runs(240, (i) => (i < 40 ? { location: "B", steps: 99 } : { location: i % 2 ? "A" : "C" }));
  const list = judgeAll(rows, method).get("apply_leave")!;
  const weakest = weakestGroup(list, method, flowOf(list, method).score);
  assert.equal(weakest?.value, "B");
  assert.equal(flowGroups(list, method, "location").find((g) => g.value === "B")!.score, 0);
});

test("small random gaps between groups are not called unequal", () => {
  const rows = runs(240, (i) => ({ location: ["A", "B", "C"][i % 3]!, steps: i % 5 ? leave.promise.steps! : 99 }));
  const list = judgeAll(rows, method).get("apply_leave")!;
  assert.equal(weakestGroup(list, method, flowOf(list, method).score), null);
});

test("every moment counts once: Flow is all moments together, with no weights", () => {
  const payslip = method.journeys.flatMap((j) => j.transactions).find((t) => t.task === "view_payslip")!;
  const good = runs(90);
  const bad = runs(30, () => ({ task: "view_payslip", steps: 99 })).map((r, i) => ({ ...r, person: `q${i}`, minutes: payslip.promise.minutes!, switches: 0 }));
  const s = scoreAll([...good, ...bad], method);
  assert.equal(s.index.n, 120);
  assert.equal(s.index.score, 75);
});

test("a critical journey under the floor is flagged on its own", () => {
  const s = scoreAll(runs(60, (i) => ({ steps: i % 2 ? 99 : leave.promise.steps! })), method);
  assert.equal(s.index.score, 50);
  assert.ok(s.index.belowFloor.includes("attendance_leave"));
});

test("small groups and ids never leave the server", () => {
  const out = groupsOnlyCopy({ rows: [{ value: "Japanese", people: 4, events: 31 }, { value: "Hindi", people: 10, events: 90 }], personId: "104233", nested: { visitorIds: ["x"], priority: 5, size: 3 } });
  assert.deepEqual(out, {
    rows: [{ value: "Japanese", people: null, events: null, tooSmall: true }, { value: "Hindi", people: 10, events: 90 }],
    nested: { priority: 5, size: null, tooSmall: true },
  });
});
