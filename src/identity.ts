// Employee IDs never reach the database. Every ID an app sends (the
// customerId of user.identified, of a server event, or of a nudge request)
// is turned into a pseudonym here, the moment it arrives:
//
//   "104233"  ->  "emp_3f9c0a1b7e2d4c5f6a7b8c9d"
//
// The pseudonym is HMAC-SHA-256 of the workspace and the ID, keyed with
// IDENTITY_SECRET, which only this server holds. The same ID always gives
// the same pseudonym, so one employee's signals from web, phone and One
// App's server join into one profile. Without the secret, nobody can turn a
// pseudonym back into an ID, or try every possible ID to find a match (a
// plain SHA-256 of a six-digit number could be reversed in a second).
//
// Someone with profile access who knows an employee ID can still find that
// person: the console sends the ID to the server, which works out the same
// pseudonym and looks it up (POST /api/ex/people/find).
//
// Test IDs (TEST-..., PF-9...) stay as they are, so test traffic can still
// be recognised and kept out of the scores.
//
// Adobe equivalent: an identity namespace whose values are hashed before
// they are stored.

import { createHmac } from "node:crypto";
import { currentSpace } from "./db.ts";

const isProduction = process.env.NODE_ENV === "production";
if (isProduction && !process.env.IDENTITY_SECRET) {
  throw new Error("In production, IDENTITY_SECRET must be set (see docs/deploy.md). Changing it later splits every profile in two.");
}
// Locally a fixed value, so profiles survive a restart.
const SECRET = process.env.IDENTITY_SECRET ?? "orbit-experience-local-identity-secret";

const PSEUDONYM = /^emp_[0-9a-f]{24}$/;
export const isPseudonym = (id: string) => PSEUDONYM.test(id);
export const isTestId = (id: string) => id.startsWith("TEST-") || id.startsWith("PF-9");

// workspace: the workspace slug. Every sandbox of a workspace (prod, dev,
// demo) gives the same pseudonym; two companies never do.
export function pseudonymFor(id: string, workspace: string): string {
  const clean = id.trim();
  if (isPseudonym(clean) || isTestId(clean)) return clean;
  return `emp_${createHmac("sha256", SECRET).update(`${workspace}:${clean}`).digest("hex").slice(0, 24)}`;
}

// The pseudonym in the workspace this request or job belongs to.
export const pseudonym = (id: string) => pseudonymFor(id, currentSpace().workspaceSlug);

// A copy of an event's payload with its ID fields replaced by pseudonyms.
export function withPseudonyms(payload: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...payload };
  for (const key of ["customerId", "memberNumber"]) {
    if (typeof copy[key] === "string") copy[key] = pseudonym(copy[key] as string);
  }
  return copy;
}
