// Explore's protection: hidden rows must never be worked out by subtraction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { protect } from "../src/ex/explore.ts";

const cells = (...people: number[]) => people.map((n) => ({ people: n, hidden: false }));
const shown = (list: { hidden: boolean }[]) => list.map((c) => !c.hidden);

test("nothing is hidden when every row has 10 people or more", () => {
  assert.deepEqual(shown(protect(cells(40, 12, 10), 10)), [true, true, true]);
});

test("one small row also hides the next smallest, so the total can't give it away", () => {
  assert.deepEqual(shown(protect(cells(40, 4, 12, 30), 10)), [true, false, false, true]);
});

test("small rows that together hold 10 people need nothing more hidden", () => {
  assert.deepEqual(shown(protect(cells(40, 6, 5, 30), 10)), [true, false, false, true]);
});

test("a group already out of sight (no value) counts toward what is hidden", () => {
  const list = [...cells(40, 30), { people: 3, hidden: true }];
  assert.deepEqual(shown(protect(list, 10)), [true, false, false]);
});
