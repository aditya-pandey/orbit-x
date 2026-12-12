// Employee IDs become pseudonyms before anything is stored (src/identity.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { isPseudonym, pseudonymFor } from "../src/identity.ts";

test("the same employee ID always gives the same pseudonym", () => {
  assert.equal(pseudonymFor("104233", "msil"), pseudonymFor(" 104233 ", "msil"));
  assert.ok(isPseudonym(pseudonymFor("104233", "msil")));
});

test("the pseudonym does not contain the ID, and differs for each ID", () => {
  const p = pseudonymFor("104233", "msil");
  assert.ok(!p.includes("104233"));
  assert.notEqual(p, pseudonymFor("104234", "msil"));
});

test("two workspaces never share a pseudonym for the same ID", () => {
  assert.notEqual(pseudonymFor("104233", "msil"), pseudonymFor("104233", "other-company"));
});

test("a pseudonym is not hashed twice, and test IDs stay as they are", () => {
  const p = pseudonymFor("104233", "msil");
  assert.equal(pseudonymFor(p, "msil"), p);
  assert.equal(pseudonymFor("TEST-smoke-1", "msil"), "TEST-smoke-1");
  assert.equal(pseudonymFor("PF-9001", "msil"), "PF-9001");
});
