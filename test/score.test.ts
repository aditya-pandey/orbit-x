// Checks the EX Index rules on small made-up sets of runs. No database
// needed: npm test

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { methodProblem, type Method } from "../src/ex/method.ts";
import { combine, higherIsBetter, lowerIsBetter, scoreGroups, scoreIndex, scoreJourney, scoreTransaction, type Instance } from "../src/ex/score.ts";
import { groupsOnlyCopy } from "../src/ex/guard.ts";

const method = JSON.parse(readFileSync(new URL("../methods/msil.json", import.meta.url), "utf8")) as Method;
const leave = method.journeys.flatMap((j) => j.transactions).find((t) => t.task === "apply_leave")!;

function runs(count: number, change: (i: number) => Partial<Instance> = () => ({}), people = count): Instance[] {
  return Array.from({ length: count }, (_, i) => ({
    task: "apply_leave", person: `p${i % people}`, at: 0, completed: true, abandoned: false, atStep: null,
    steps: leave.steps[0], minutes: leave.minutes[0], switches: leave.switches[0], errors: 0, errorCode: null, reportsErrors: true,
    outcome: "done", hours: leave.hours[0], positive: true, channel: "web", location: "A", persona: "office", language: "en", shift: "G", grade: "L4", ...change(i),
  }));
}
const score = (rows: Instance[]) => scoreTransaction(rows, leave, method, 0.9, { resamples: 50 }).result;

test("the shipped method is valid, and unsafe ones are refused", () => {
  assert.equal(methodProblem(method), null);
  assert.match(methodProblem({ ...method, kMin: 3 })!, /at least 10 people/);
  assert.match(methodProblem({ ...method, weights: { ...method.weights, effort: 30 } })!, /add up to 100/);
});

test("the target scores 100, the worst value 0, and nothing goes outside", () => {
  assert.equal(lowerIsBetter(4, [4, 14]), 100);
  assert.equal(lowerIsBetter(9, [4, 14]), 50);
  assert.equal(lowerIsBetter(99, [4, 14]), 0);
  assert.equal(higherIsBetter(98, [60, 98]), 100);
  assert.equal(higherIsBetter(10, [60, 98]), 0);
});

test("no runs gives no score, never a default", () => {
  const r = score([]);
  assert.equal(r.status, "none");
  assert.equal(r.score, null);
  assert.ok(Object.values(r.dims).every((d) => d.score === null));
  assert.equal(scoreIndex([{ id: "a", critical: false, importance: 1, score: null }], method).score, null);
});

test("runs at target on every dimension score 100", () => {
  const r = score(runs(100, (i) => ({ language: i % 2 ? "hi" : "en" })));
  // Sentiment is pulled slightly towards the journey's average, which is above its 90% target here.
  assert.equal(Math.round(r.score!), 100);
  assert.equal(r.evidence, 1);
});

test("a missing dimension drops out instead of counting as zero", () => {
  const r = score(runs(100, () => ({ positive: null, hours: null })));
  assert.equal(r.dims.speed.score, null);
  assert.equal(r.dims.sentiment.score, null);
  assert.equal(Math.round(r.score!), 100);
  assert.equal(r.evidence, 0.6);
});

test("an app that never reports errors is not treated as error-free", () => {
  const r = score(runs(100, () => ({ reportsErrors: false })));
  assert.equal(r.dims.reliability.score, null);
  // Reliability (15) and inclusion (5: there is only one group here) are missing.
  assert.equal(r.evidence, 0.8);
});

test("too little evidence gives no score", () => {
  assert.equal(combine({ completion: 90, reliability: 90 }, method).score, null);
  const r = score(runs(20));
  assert.equal(r.status, "thin");
  assert.equal(r.score, null);
});

test("fewer than 10 people are never reported, however many runs they made", () => {
  const r = score(runs(400, () => ({}), 9));
  assert.equal(r.status, "hidden");
  assert.equal(r.n, null);
  assert.equal(r.people, null);
  const groups = scoreGroups([...runs(100), ...runs(50, () => ({ location: "B" }), 9)], leave, method, 0.9, "location");
  assert.deepEqual(groups.find((g) => g.value === "B"), { value: "B", hidden: true, score: null, ci: null, n: null, people: null, values: null });
});

test("a request sent back is not right first time", () => {
  const r = score(runs(100, (i) => ({ outcome: i < 21 ? "sent_back" : "done" })));
  assert.equal(r.dims.completion.value, 79);
  assert.equal(r.dims.completion.score, 50);
});

test("speed uses what three in four people get, so a few very slow ones don't hide", () => {
  const r = score(runs(100, (i) => ({ hours: i < 70 ? 24 : 72 })));
  assert.equal(r.dims.speed.value, 72);
  assert.equal(r.dims.speed.score, 0);
});

test("one group having a worse time lowers inclusion and is named", () => {
  const r = score(runs(200, (i) => (i % 2 ? { language: "hi", steps: 14, minutes: 8, completed: i % 4 === 1, outcome: i % 4 === 1 ? "done" : null } : {})));
  assert.ok(r.dims.inclusion.value! < 0.85);
  assert.equal(r.detail.weakest!.by, "language");
  assert.equal(r.detail.weakest!.value, "hi");
});

test("small random gaps between groups are not called unequal", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const r = score(runs(240, (i) => ({ location: "ABCDEF"[i % 6]!, steps: 4 + Math.round(random() * 8), completed: random() > 0.15 })));
  assert.equal(r.detail.weakest, null);
  assert.equal(r.dims.inclusion.score, 100);
});

test("a failing critical journey caps the index", () => {
  const index = scoreIndex([
    { id: "pay", critical: true, importance: 1, score: 30 },
    { id: "meetings", critical: false, importance: 9, score: 95 },
  ], method);
  assert.equal(index.score, 45);
  assert.equal(index.cappedBy, "pay");
  assert.ok(Math.abs(index.weightedMean! - 88.5) < 1e-9);
});

test("low coverage marks the index provisional", () => {
  const index = scoreIndex([{ id: "a", critical: false, importance: 1, score: 80 }, { id: "b", critical: false, importance: 1, score: null }], method);
  assert.equal(index.coverage, 0.5);
  assert.equal(index.provisional, true);
});

test("a journey weights its transactions by use", () => {
  assert.equal(scoreJourney([{ n: 300, score: 80 }, { n: 100, score: 40 }, { n: null, score: null }]), 70);
});

test("the same data always gives the same confidence range", () => {
  const rows = runs(120, (i) => ({ steps: 4 + (i % 9), completed: i % 7 !== 0, outcome: i % 7 ? "done" : null }));
  assert.deepEqual(score(rows).ci, score(rows).ci);
  assert.ok(score(rows).ci![0] <= score(rows).score! && score(rows).ci![1] >= score(rows).score!);
});

test("small groups and ids never leave the server", () => {
  const out = groupsOnlyCopy({ rows: [{ value: "Japanese", people: 4, events: 31 }, { value: "Hindi", people: 10, events: 90 }], personId: "104233", nested: { visitorIds: ["x"], priority: 5, size: 3 } });
  assert.deepEqual(out, {
    rows: [{ value: "Japanese", people: null, events: null, tooSmall: true }, { value: "Hindi", people: 10, events: 90 }],
    nested: { priority: 5, size: null, tooSmall: true },
  });
});
