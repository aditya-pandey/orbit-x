// One employee's profile: who they are (work attributes only), which apps
// and screens they use, every task they tried and how it went next to
// everyone else, the cohorts and loops they are in, and their signals as
// they arrive. The person is known only by a pseudonym (identity.ts).
//
// Only people with profile access reach this file (src/routes/ex.ts checks),
// and each profile opened is written to the audit log (src/audit.ts).
// Adobe equivalent: the Real-Time Customer Profile viewer.

import { pool } from "../db.ts";
import { isPseudonym, pseudonym } from "../identity.ts";
import { liveMethod } from "./method.ts";

const WINDOW_DAYS = 84;

// Work attributes the apps send in profile.updated. Never a name or contact.
const ATTRIBUTES = ["persona", "locationId", "shiftCode", "grade", "language", "joinedOn"];
const attributesOf = (raw: Record<string, unknown>) =>
  Object.fromEntries(ATTRIBUTES.filter((k) => raw?.[k] !== undefined).map((k) => [k, raw[k]]));

const NOT_TEST = "person_id NOT LIKE 'TEST-%' AND person_id NOT LIKE 'PF-9%'";

// The most recently active people, newest first.
export async function listPeople(limit = 50) {
  const { rows } = await pool.query<{ id: string; attributes: Record<string, unknown>; apps: string[]; events: number; first_seen: Date; last_seen: Date; tasks: number }>(
    `SELECT p.person_id AS id, p.attributes, p.sources_used AS apps, p.event_count AS events, p.first_seen, p.last_seen,
            (SELECT count(*)::int FROM ex_instances i WHERE i.person_id = p.person_id AND i.started_at >= now() - interval '28 days') AS tasks
     FROM profiles p
     WHERE ${NOT_TEST} AND p.member_number IS NOT NULL
     ORDER BY p.last_seen DESC NULLS LAST LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({ id: r.id, attributes: attributesOf(r.attributes), apps: r.apps ?? [], events: r.events, tasks: r.tasks, firstSeen: r.first_seen, lastSeen: r.last_seen }));
}

// An employee ID, or a pseudonym, to the pseudonym held. Null when nothing
// is held about them. The ID itself is never stored or logged.
export async function findPerson(given: string): Promise<string | null> {
  const id = isPseudonym(given) ? given : pseudonym(given);
  const { rows } = await pool.query(
    // Signals land in events at once; profiles catch up about 2 seconds later.
    `SELECT 1 FROM profiles WHERE person_id = $1
     UNION ALL SELECT 1 FROM events WHERE customer_id = $1 OR payload->>'customerId' = $1
     LIMIT 1`,
    [id],
  );
  return rows.length ? id : null;
}

type Run = {
  task: string; started_at: Date; completed: boolean; abandoned: boolean; steps: number | null; minutes: number | null;
  errors: number; error_code: string | null; outcome: string | null; hours: number | null; positive: boolean | null; at_step: string | null; source_id: string | null;
};
type Signal = { id: string; type: string; payload: Record<string, unknown>; event_time: Date; source_id: string | null };

const avg = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

export async function personProfile(id: string) {
  const method = await liveMethod();
  const [profile, runs, everyone, signals, cohorts, loops] = await Promise.all([
    pool.query<{ attributes: Record<string, unknown>; apps: string[]; visitor_ids: string[]; events: number; first_seen: Date; last_seen: Date }>(
      "SELECT attributes, sources_used AS apps, visitor_ids, event_count AS events, first_seen, last_seen FROM profiles WHERE person_id = $1", [id]),
    pool.query<Run>(
      `SELECT task, started_at, completed, abandoned, steps, active_ms / 60000 AS minutes, errors, error_code, outcome, hours, positive, at_step, source_id
       FROM ex_instances WHERE person_id = $1 AND started_at >= now() - make_interval(days => $2) ORDER BY started_at DESC`, [id, WINDOW_DAYS]),
    // Everyone, task by task, over the same weeks: the yardstick for this person.
    pool.query<{ task: string; runs: number; success: number; minutes: number | null }>(
      `SELECT task, count(*)::int AS runs,
              avg(CASE WHEN completed AND (outcome IS NULL OR outcome = 'done') THEN 1 ELSE 0 END)::float8 AS success,
              avg(active_ms / 60000) FILTER (WHERE completed)::float8 AS minutes
       FROM ex_instances WHERE NOT is_test AND started_at >= now() - make_interval(days => $1) GROUP BY task`, [WINDOW_DAYS]),
    personSignals(id),
    pool.query<{ id: string; name: string; entered_at: Date }>(
      `SELECT s.id, s.name, m.entered_at FROM segment_members m JOIN segments s ON s.id = m.segment_id
       WHERE m.person_id = $1 AND m.exited_at IS NULL ORDER BY m.entered_at DESC`, [id]),
    pool.query<{ name: string; status: string; step_key: string; entered_at: Date }>(
      `SELECT j.name, r.status, r.step_key, r.entered_at FROM journey_runs r JOIN journeys j ON j.id = r.journey_id
       WHERE r.person_id = $1 ORDER BY r.entered_at DESC LIMIT 10`, [id]),
  ]);
  const p = profile.rows[0];
  const names = new Map<string, { name: string; journey: string }>();
  for (const j of method?.journeys ?? []) for (const t of j.transactions) names.set(t.task, { name: t.name, journey: j.name });
  const yardstick = new Map(everyone.rows.map((r) => [r.task, r]));

  // Each task they tried: how it went for them, and for everyone.
  const byTask = new Map<string, Run[]>();
  for (const r of runs.rows) (byTask.get(r.task) ?? byTask.set(r.task, []).get(r.task)!).push(r);
  const tasks = [...byTask].map(([task, list]) => {
    const done = list.filter((r) => r.completed);
    const answered = list.filter((r) => r.positive !== null);
    const all = yardstick.get(task);
    return {
      task, name: names.get(task)?.name ?? task, journey: names.get(task)?.journey ?? "",
      attempts: list.length, finished: done.length, stopped: list.filter((r) => r.abandoned).length,
      success: 100 * list.filter((r) => r.completed && (r.outcome === null || r.outcome === "done")).length / list.length,
      minutes: avg(done.flatMap((r) => (r.minutes === null ? [] : [r.minutes]))),
      steps: avg(done.flatMap((r) => (r.steps === null ? [] : [r.steps]))),
      errors: list.reduce((n, r) => n + r.errors, 0),
      liked: answered.filter((r) => r.positive).length, answered: answered.length,
      last: list[0]!.started_at,
      everyone: all ? { success: 100 * all.success, minutes: all.minutes } : null,
    };
  }).sort((a, b) => b.attempts - a.attempts);

  // Which screens they open most: what they use the app for.
  const screens = new Map<string, number>();
  for (const s of signals) if (s.type === "screen.viewed" && typeof s.payload.screen === "string") screens.set(s.payload.screen, (screens.get(s.payload.screen) ?? 0) + 1);
  const nudges = { shown: signals.filter((s) => s.type === "nudge.displayed").length, clicked: signals.filter((s) => s.type === "nudge.clicked").length };

  return {
    id,
    attributes: attributesOf(p?.attributes ?? {}),
    apps: p?.apps ?? [...new Set(signals.flatMap((s) => (s.source_id ? [s.source_id] : [])))],
    devices: p?.visitor_ids?.length ?? 0,
    events: p?.events ?? signals.length,
    firstSeen: p?.first_seen ?? signals.at(-1)?.event_time ?? null,
    lastSeen: p?.last_seen ?? signals[0]?.event_time ?? null,
    labels: method?.labels ?? {},
    tasks,
    totals: {
      attempts: runs.rows.length,
      finished: runs.rows.filter((r) => r.completed).length,
      stopped: runs.rows.filter((r) => r.abandoned).length,
      errors: runs.rows.reduce((n, r) => n + r.errors, 0),
    },
    recent: runs.rows.slice(0, 12).map((r) => ({
      task: r.task, name: names.get(r.task)?.name ?? r.task, at: r.started_at, app: r.source_id,
      state: r.completed ? (r.outcome && r.outcome !== "done" ? r.outcome : "finished") : r.abandoned ? "stopped" : "open",
      atStep: r.at_step, minutes: r.minutes, steps: r.steps, errors: r.errors, errorCode: r.error_code, hours: r.hours, liked: r.positive,
    })),
    screens: [...screens].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([screen, views]) => ({ screen, views })),
    nudges,
    cohorts: cohorts.rows.map((c) => ({ id: c.id, name: c.name, since: c.entered_at })),
    loops: loops.rows.map((l) => ({ name: l.name, status: l.status, step: l.step_key, since: l.entered_at })),
    // Newest first. Payloads hold codes, counts and timings only (no names,
    // typed text or amounts are ever accepted), so they are shown as sent.
    signals: signals.slice(0, 60).map((s) => ({ id: s.id, type: s.type, at: s.event_time, app: s.source_id, payload: s.payload })),
  };
}

// The person's signals, newest first. A browser's signals belong to whoever
// signed in on it last (the event_people rule), so on a shared kiosk each
// signal goes to the right person.
async function personSignals(id: string): Promise<Signal[]> {
  const { rows } = await pool.query<Signal>(
    `WITH theirs AS (
       SELECT e.id, e.type, e.payload, e.event_time, e.source_id, e.visitor_id
       FROM events e
       WHERE e.customer_id = $1
          OR e.visitor_id IN (SELECT v.visitor_id FROM events v WHERE v.payload->>'customerId' = $1 AND v.visitor_id IS NOT NULL)
     )
     SELECT t.id::text, t.type, t.payload, t.event_time, t.source_id
     FROM theirs t JOIN event_people p ON p.event_row_id = t.id
     WHERE COALESCE(p.member_number, t.visitor_id::text) = $1 AND t.event_time >= now() - make_interval(days => $2)
     ORDER BY t.event_time DESC, t.id DESC LIMIT 400`,
    [id, WINDOW_DAYS],
  );
  return rows;
}
