// The published scoring method: which journeys and tasks exist, and what
// each task promises. It is data, not code (methods/msil.json, stored in
// ex_method), so another company is another file, and a change is a new
// version rather than a silent edit.
//
// Method 2.0 is FLOW: a moment flowed when it was First time right, Light,
// On time and done Without help, and the person didn't rate it unhappy.
// The score is the share of moments that flowed (src/ex/score.ts).

import { pool } from "../db.ts";

// The measures a fix or a problem is about, each in its own unit. Each one
// is also a FLOW check (CHECKS in score.ts), except the group gap, which is
// shown beside the score, never inside it.
export const DIMENSIONS = ["effort", "time", "completion", "speed", "reliability", "continuity", "sentiment", "inclusion"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

// What a task promises. A check whose promise is left out isn't picked for
// that task (viewing a payslip has nothing to approve, so no turnaround).
export type Promised = { steps?: number; minutes?: number; hours?: number; switches?: number };
export const PROMISE_KEYS = ["steps", "minutes", "hours", "switches"] as const;
export type Transaction = {
  task: string; name: string; system: string;
  promise: Promised;
  basis: "concept" | "proposed" | "baseline";
};
export type Journey = {
  id: string; name: string; goal: string; critical: boolean;
  systems: string; transactions: Transaction[];
};
export type Method = {
  version: string; status: "provisional" | "approved"; summary: string; source: string;
  // nMin: moments before a share is shown. kMin: people before a group is shown.
  nMin: number; kMin: number;
  // A critical journey whose Flow falls below this is flagged on its own.
  floor: number;
  // An unfinished try followed by another within this many hours is one moment.
  retryHours: number;
  journeys: Journey[];
  // Readable names for the codes apps send, e.g. GGN-PLANT → Gurgaon Plant.
  labels: Record<"location" | "persona" | "language" | "channel", Record<string, string>>;
};

// What is wrong with a method document, or null when it can be published.
export function methodProblem(m: Method): string | null {
  if (!m || typeof m !== "object" || !/^[0-9]+\.[0-9]+$/.test(m.version ?? "")) return "version must look like 2.0";
  if (!(m.kMin >= 10)) return "kMin must be at least 10 people: smaller groups could identify someone";
  if (!(m.nMin >= 30)) return "nMin must be at least 30 moments";
  if (!(m.floor > 0 && m.floor < 100)) return "floor must be a share between 0 and 100";
  if (!(m.retryHours > 0 && m.retryHours <= 72)) return "retryHours must be between 0 and 72";
  if (!Array.isArray(m.journeys) || !m.journeys.length) return "the method needs at least one journey";
  const tasks = new Set<string>();
  for (const j of m.journeys) {
    // A journey with no tasks yet is allowed: it shows as "not measured yet".
    if (!j.id || !Array.isArray(j.transactions)) return `${j.id ?? "a journey"}: needs an id and a list of tasks`;
    for (const t of j.transactions) {
      if (tasks.has(t.task)) return `${t.task} appears in two journeys`;
      tasks.add(t.task);
      if (!t.promise || typeof t.promise !== "object") return `${t.task}: needs a promise`;
      for (const [key, value] of Object.entries(t.promise)) {
        if (!(PROMISE_KEYS as readonly string[]).includes(key)) return `${t.task}: ${key} isn't something a task can promise`;
        if (!(typeof value === "number" && value >= 0)) return `${t.task}: the ${key} promise must be a number, 0 or more`;
      }
    }
  }
  return null;
}

// A sandbox still on a method from before FLOW (1.x, weights and bands, no
// promises) has no method this code can score with, until 2.0 is published
// there: npm run ex -- method methods/msil.json --space <workspace>/<sandbox>
export async function liveMethod(): Promise<Method | null> {
  const found = await pool.query<{ body: Method }>("SELECT body FROM ex_method WHERE live");
  const body = found.rows[0]?.body;
  return body && body.journeys?.every((j) => j.transactions?.every((t) => t.promise)) ? body : null;
}

// Publishes a version and makes it the live one. A published version never
// changes: the same number with different content is refused.
export async function publishMethod(m: Method, note = ""): Promise<"published" | "already live"> {
  const problem = methodProblem(m);
  if (problem) throw new Error(problem);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const same = await client.query<{ same: boolean; live: boolean }>("SELECT body = $2::jsonb AS same, live FROM ex_method WHERE version = $1", [m.version, JSON.stringify(m)]);
    if (same.rows[0] && !same.rows[0].same) throw new Error(`method ${m.version} is already published with different content; give the change a new version number`);
    if (same.rows[0]?.live) {
      await client.query("COMMIT");
      return "already live";
    }
    await client.query("UPDATE ex_method SET live = false WHERE live");
    await client.query(
      "INSERT INTO ex_method (version, body, live, note) VALUES ($1, $2, true, $3) ON CONFLICT (version) DO UPDATE SET live = true",
      [m.version, JSON.stringify(m), note],
    );
    await client.query("COMMIT");
    return "published";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
