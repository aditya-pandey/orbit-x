// Filters and dates: what a request may ask for, and which combinations stay
// hidden because they would describe a few people.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readScope, scopeKey, singlesOut, startOfDay } from "../src/ex/scope.ts";
import type { Instance } from "../src/ex/score.ts";

const NOW = Date.parse("2026-12-11T06:00:00Z");
const read = (q: Record<string, string>) => readScope(q, "Asia/Kolkata", NOW);
const people = (n: number, from: number, is: Partial<Instance>) => Array.from({ length: n }, (_, i) => ({ person: `p${from + i}`, location: "A", shift: "G", persona: "office", grade: "L4", language: "en", channel: "web", ...is }) as Instance);

test("filters combine, and the old single filter still works", () => {
  assert.deepEqual(read({ days: "7", location: "GGN-PLANT", shift: "B" }), { days: 7, end: null, filter: { location: "GGN-PLANT", shift: "B" } });
  assert.deepEqual(read({ by: "persona", value: "shopfloor" }), { days: 28, end: null, filter: { persona: "shopfloor" } });
  assert.equal(scopeKey(read({ shift: "B", location: "A" }) as never), scopeKey(read({ location: "A", shift: "B" }) as never));
});

test("bad filters and dates are refused", () => {
  for (const q of [{ days: "9" }, { by: "name", value: "x" }, { location: "'; DROP" }, { from: "2026-12-01", to: "2026-12-03" }, { from: "2026-12-01", to: "2027-01-03" }, { from: "2026-01-01", to: "2026-01-20" }, { from: "2026-13-45", to: "2026-12-01" }, { from: "2026-12-01" }]) {
    assert.ok("problem" in read(q as Record<string, string>), JSON.stringify(q));
  }
});

test("dates are whole days in the workspace's own time zone", () => {
  assert.equal(new Date(startOfDay("2026-11-01", "Asia/Kolkata")).toISOString(), "2026-10-31T18:30:00.000Z");
  const scope = read({ from: "2026-11-01", to: "2026-11-30" });
  assert.ok(!("problem" in scope) && scope.days === 30 && new Date(scope.end!).toISOString() === "2026-11-30T18:30:00.000Z");
  // A range that includes today runs up to now.
  assert.equal((read({ from: "2026-12-01", to: "2026-12-11" }) as { end: number | null }).end, null);
});

test("a filter that leaves under ten people is hidden", () => {
  const rows = [...people(40, 0, {}), ...people(9, 100, { shift: "B" })];
  assert.equal(singlesOut(rows, { shift: "B" }, 10), true);
  assert.equal(singlesOut(rows, {}, 10), false);
});

test("a filter that leaves out only a few people is hidden too", () => {
  // Everyone minus shift G is three people, so showing G would reveal them.
  assert.equal(singlesOut([...people(40, 0, {}), ...people(3, 100, { shift: "B" })], { shift: "G" }, 10), true);
  // The same through a combination: location A has 40 on G and 4 on B.
  const rows = [...people(40, 0, {}), ...people(4, 100, { shift: "B" }), ...people(30, 200, { location: "Z", shift: "B" })];
  assert.equal(singlesOut(rows, { location: "A" }, 10), false);
  assert.equal(singlesOut(rows, { location: "A", shift: "G" }, 10), true);
});
