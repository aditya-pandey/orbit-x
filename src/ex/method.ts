// The published scoring method: which journeys and transactions exist, what
// "good" and "worst" mean for each, and the weights. It is data, not code
// (methods/msil.json, stored in ex_method), so another company is
// another file, and a change is a new version rather than a silent edit.

import { pool } from "../db.ts";

export const DIMENSIONS = ["effort", "completion", "speed", "reliability", "continuity", "sentiment", "inclusion"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

// [target, worst]: the target scores 100, the worst value scores 0.
export type Band = [number, number];
export type Transaction = {
  task: string; name: string; system: string;
  steps: Band; minutes: Band; hours: Band; switches: Band;
  basis: "concept" | "proposed";
};
export type Journey = {
  id: string; name: string; goal: string; critical: boolean;
  reach: number; frequency: number; systems: string; transactions: Transaction[];
};
export type Method = {
  version: string; status: "provisional" | "approved"; summary: string; source: string;
  weights: Record<Dimension, number>;
  // completion, sentiment and inclusion: [floor, target]. reliability: [worst, target] failure %.
  floors: { completion: Band; reliability: Band; sentiment: Band; inclusion: Band };
  cap: number; nMin: number; kMin: number; minEvidence: number; provisionalBelow: number; shrinkage: number;
  journeys: Journey[];
  // Readable names for the codes apps send, e.g. GGN-PLANT → Gurgaon Plant.
  labels: Record<"location" | "persona" | "language" | "channel", Record<string, string>>;
};

// What is wrong with a method document, or null when it can be published.
export function methodProblem(m: Method): string | null {
  if (!m || typeof m !== "object" || !/^[0-9]+\.[0-9]+$/.test(m.version ?? "")) return "version must look like 1.0";
  const sum = DIMENSIONS.reduce((n, d) => n + (m.weights?.[d] ?? NaN), 0);
  if (sum !== 100) return `the seven weights must add up to 100 (now ${sum})`;
  if (!(m.kMin >= 10)) return "kMin must be at least 10 people: smaller groups could identify someone";
  if (!(m.nMin >= 30)) return "nMin must be at least 30 runs";
  if (!Array.isArray(m.journeys) || !m.journeys.length) return "the method needs at least one journey";
  const tasks = new Set<string>();
  for (const j of m.journeys) {
    if (!(j.reach > 0 && j.reach <= 1) || !(j.frequency > 0)) return `${j.id}: reach must be 0 to 1 and frequency above 0`;
    for (const t of j.transactions) {
      if (tasks.has(t.task)) return `${t.task} appears in two journeys`;
      tasks.add(t.task);
      for (const key of ["steps", "minutes", "hours", "switches"] as const) {
        if (!(t[key]?.[0] < t[key]?.[1])) return `${t.task}: the ${key} target must be below the worst value`;
      }
    }
  }
  return null;
}

export async function liveMethod(): Promise<Method | null> {
  const found = await pool.query<{ body: Method }>("SELECT body FROM ex_method WHERE live");
  return found.rows[0]?.body ?? null;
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
