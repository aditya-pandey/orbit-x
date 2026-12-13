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

// The most a task can promise. Past these a promise is almost certainly a
// typing slip (300 steps, 9000 minutes), not a decision.
export const PROMISE_MAX: Record<keyof Promised, number> = { steps: 200, minutes: 480, hours: 2160, switches: 20 };
// Task keys are what apps send (task.started { task: "apply_leave" }), so
// they stay plain: lower case, digits, _ . -
export const TASK_KEY = /^[a-z0-9][a-z0-9_.-]{0,79}$/;
export const JOURNEY_ID = /^[a-z0-9][a-z0-9_]{0,39}$/;
const words = (v: unknown, most: number) => typeof v === "string" && v.trim().length > 0 && v.length <= most;

// What is wrong with a method document, or null when it can be published.
export function methodProblem(m: Method): string | null {
  if (!m || typeof m !== "object" || !/^[0-9]+\.[0-9]+$/.test(m.version ?? "")) return "version must look like 2.0";
  if (m.status !== "provisional" && m.status !== "approved") return "status must be provisional or approved";
  if (!(m.kMin >= 10)) return "kMin must be at least 10 people: smaller groups could identify someone";
  if (!(m.nMin >= 30)) return "nMin must be at least 30 moments";
  if (!(m.floor > 0 && m.floor < 100)) return "floor must be a share between 0 and 100";
  if (!(m.retryHours > 0 && m.retryHours <= 72)) return "retryHours must be between 0 and 72";
  if (!Array.isArray(m.journeys) || !m.journeys.length) return "the method needs at least one journey";
  const tasks = new Set<string>();
  const ids = new Set<string>();
  for (const j of m.journeys) {
    // A journey with no tasks yet is allowed: it shows as "not measured yet".
    if (!j || !Array.isArray(j.transactions)) return `${j?.id ?? "a journey"}: needs an id and a list of tasks`;
    if (!JOURNEY_ID.test(j.id ?? "")) return `${j.id || "a journey"}: the id must be lower case letters, digits and _`;
    if (ids.has(j.id)) return `two journeys have the id ${j.id}`;
    ids.add(j.id);
    if (!words(j.name, 60)) return `${j.id}: needs a name of up to 60 characters`;
    if (typeof j.critical !== "boolean") return `${j.id}: critical must be true or false`;
    for (const t of j.transactions) {
      if (!t || !TASK_KEY.test(t.task ?? "")) return `${t?.task || "a task"} in ${j.id}: the key must be lower case letters, digits and _ . -, as the app sends it`;
      if (tasks.has(t.task)) return `${t.task} appears twice`;
      tasks.add(t.task);
      if (!words(t.name, 80)) return `${t.task}: needs a name of up to 80 characters`;
      if (!t.promise || typeof t.promise !== "object") return `${t.task}: needs a promise`;
      for (const [key, value] of Object.entries(t.promise)) {
        if (!(PROMISE_KEYS as readonly string[]).includes(key)) return `${t.task}: ${key} isn't something a task can promise`;
        if (!(typeof value === "number" && value >= 0)) return `${t.task}: the ${key} promise must be a number, 0 or more`;
        const most = PROMISE_MAX[key as keyof Promised];
        if (value > most) return `${t.task}: a ${key} promise over ${most} is almost certainly a slip`;
      }
    }
  }
  return null;
}

// Versions are "major.minor", compared as numbers, so 2.10 comes after 2.9.
const parts = (v: string) => v.split(".").map(Number);
export const compareVersions = (a: string, b: string) => parts(a)[0] - parts(b)[0] || parts(a)[1] - parts(b)[1];
// The number a console edit gets: one minor step past the newest so far.
export function nextVersion(versions: string[]): string {
  const newest = [...versions].sort(compareVersions).at(-1) ?? "1.0";
  const [major, minor] = parts(newest);
  return `${major}.${minor + 1}`;
}

// Every version, newest first, for the history list.
// usable: whether this code can score with it (a 1.x method from before
// FLOW has no promises, so it can't be made live again).
export async function methodVersions(): Promise<{ version: string; live: boolean; note: string; publishedAt: Date; journeys: number; tasks: number; usable: boolean }[]> {
  const { rows } = await pool.query(`
    SELECT version, live, note, published_at AS "publishedAt", body,
           jsonb_array_length(COALESCE(body->'journeys', '[]')) AS journeys,
           (SELECT count(*)::int FROM jsonb_array_elements(COALESCE(body->'journeys', '[]')) j, jsonb_array_elements(COALESCE(j->'transactions', '[]'))) AS tasks
    FROM ex_method`);
  return rows
    .map(({ body, ...row }) => ({ ...row, usable: methodProblem(body) === null }))
    .sort((a, b) => compareVersions(b.version, a.version));
}

// A change made in the console. The server picks the number, so two people
// can't both call their change 2.1. base is the version the editor started
// from: if someone else published since, the change is refused rather than
// quietly undoing theirs (the same idea as a merge conflict in git).
export async function publishEdit(draft: Method, base: string, note: string): Promise<{ version: string } | { conflict: string } | { problem: string }> {
  const versions = (await pool.query<{ version: string }>("SELECT version FROM ex_method")).rows.map((r) => r.version);
  const method = { ...draft, version: nextVersion(versions) };
  const problem = methodProblem(method);
  if (problem) return { problem };
  try {
    await publishMethod(method, note, { base });
  } catch (error) {
    if (error instanceof Conflict) return { conflict: error.live };
    // Two publishes in the same instant: the second finds its number taken.
    if (/already published/.test((error as Error).message)) return { conflict: method.version };
    throw error;
  }
  return { version: method.version };
}
class Conflict extends Error {
  live: string;
  constructor(live: string) { super(`the live method is now ${live}`); this.live = live; }
}

// Makes an earlier version live again, exactly as it was published. Nothing
// is deleted: the version that was live stays in the history too.
export async function restoreVersion(version: string): Promise<"restored" | "already live" | "not found" | string> {
  const found = await pool.query<{ body: Method; live: boolean }>("SELECT body, live FROM ex_method WHERE version = $1", [version]);
  const row = found.rows[0];
  if (!row) return "not found";
  if (row.live) return "already live";
  const problem = methodProblem(row.body);
  if (problem) return `${version} can't be scored by this version of orbit-X: ${problem}`;
  await publishMethod(row.body, "", { restore: true });
  return "restored";
}

// Tasks apps sent in the last days that no journey lists. They are stored,
// but count in no score until someone adds them to a journey.
export async function unmappedTasks(days: number): Promise<{ task: string; runs: number; people: number; lastSeen: Date; apps: string[] }[] | null> {
  const method = await liveMethod();
  if (!method) return null;
  const known = method.journeys.flatMap((j) => j.transactions.map((t) => t.task));
  const { rows } = await pool.query(`
    SELECT i.task, count(*)::int AS runs, count(DISTINCT i.person_id)::int AS people, max(i.started_at) AS "lastSeen",
           COALESCE(array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '{}') AS apps
    FROM ex_instances i LEFT JOIN sources s ON s.id = i.source_id
    WHERE NOT i.is_test AND i.started_at >= now() - make_interval(days => $1) AND NOT (i.task = ANY($2::text[]))
    GROUP BY i.task ORDER BY runs DESC, i.task LIMIT 50`, [days, known]);
  return rows;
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
// changes: the same number with different content is refused. Going back to
// an older number needs restore, so publishing methods/msil.json from the
// command line can't quietly undo a change made since in the console.
// base, when given, must still be the live version once the table is locked.
export async function publishMethod(m: Method, note = "", { restore = false, base }: { restore?: boolean; base?: string } = {}): Promise<"published" | "already live"> {
  const problem = methodProblem(m);
  if (problem) throw new Error(problem);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // One publish at a time: a second waits here until the first is done.
    await client.query("LOCK TABLE ex_method IN EXCLUSIVE MODE");
    if (base !== undefined) {
      const live = (await client.query<{ version: string }>("SELECT version FROM ex_method WHERE live")).rows[0]?.version ?? "none";
      if (live !== base) throw new Conflict(live);
    }
    const same = await client.query<{ same: boolean; live: boolean }>("SELECT body = $2::jsonb AS same, live FROM ex_method WHERE version = $1", [m.version, JSON.stringify(m)]);
    if (same.rows[0] && !same.rows[0].same) throw new Error(`method ${m.version} is already published with different content; give the change a new version number`);
    if (same.rows[0]?.live) {
      await client.query("COMMIT");
      return "already live";
    }
    const newest = (await client.query<{ version: string }>("SELECT version FROM ex_method")).rows.map((r) => r.version).sort(compareVersions).at(-1);
    if (!restore && newest && compareVersions(m.version, newest) < 0) {
      throw new Error(`method ${newest} is newer (published in the console?). Download it from Data, Method into the file, or restore ${m.version} there`);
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
