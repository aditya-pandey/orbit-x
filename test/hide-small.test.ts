// Small groups stay hidden, even from someone with a calculator.
import "dotenv/config";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pool, controlPool } from "../src/db.ts";
import { hideSmall } from "../src/ex/insight.ts";

const counts = (...people: number[]) => hideSmall(people.map((n) => ({ people: n })), 10).map((x) => x.people);

test("counts of ten or more are shown", () => assert.deepEqual(counts(420, 61, 10), [420, 61, 10]));
test("one small group takes the next smallest with it, or subtraction would reveal it", () => assert.deepEqual(counts(420, 61, 4), [420, null, null]));
test("small groups that add up to ten or more need no company", () => assert.deepEqual(counts(420, 61, 6, 5), [420, 61, null, null]));
test("an empty group is plainly empty", () => assert.deepEqual(counts(420, 0), [420, 0]));
test.after(async () => { await Promise.allSettled([pool.end?.(), controlPool.end()]); });
