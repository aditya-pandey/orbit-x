// Keeps the saved profiles (the "profiles" materialized view) up to date.
// New events ask for a refresh; one refresh about 2 seconds later covers
// every event that arrived in between. Adobe equivalent: profile updates as
// events stream in (partial: Adobe updates each profile, we rebuild them all).

import { currentSpace, pool, runInSpace } from "./db.ts";
import { evaluateSegments } from "./segments.ts";
import { enterJourneys } from "./journeys.ts";
import { forgetRuns } from "./ex/report.ts";

const REFRESH_DELAY_MS = 2000;

// CONCURRENTLY: readers keep seeing the old answer until the new one is
// ready, instead of waiting. It needs the unique index from 004_profiles.sql.
const REFRESH_SQL = "REFRESH MATERIALIZED VIEW CONCURRENTLY profiles";
// Task runs, which the EX Index is worked out from (024_ex_index.sql).
const REFRESH_RUNS_SQL = "REFRESH MATERIALIZED VIEW CONCURRENTLY ex_instances";

type Log = { info: (message: string) => void; error: (message: string) => void };

// Each sandbox has its own timer and its own queue: refreshes of one sandbox
// run one after another, never two at once; sandboxes don't wait for each other.
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const queues = new Map<string, Promise<void>>();

// Adds a job to the current sandbox's queue; the queue keeps going even if
// the job fails (the caller still sees the error).
function enqueue(job: () => Promise<void>): Promise<void> {
  const space = currentSpace();
  const run = (queues.get(space.schema) ?? Promise.resolve()).then(() => runInSpace(space, job));
  queues.set(space.schema, run.catch(() => undefined));
  return run;
}

// Rebuilds every profile from the event log and says how long it took.
export async function refreshProfiles(): Promise<number> {
  const started = performance.now();
  await pool.query(REFRESH_SQL);
  await pool.query(REFRESH_RUNS_SQL);
  forgetRuns();
  return Math.round(performance.now() - started);
}

// One rebuild: profiles, then segments, then journey entries.
async function rebuild(log: Log): Promise<void> {
  try {
    const ms = await refreshProfiles();
    log.info(`profiles refreshed in ${ms} ms`);
  } catch (error) {
    // A failed refresh only means profiles stay old; the events are safe.
    log.error(`profile refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  // Segments read profiles, so they are evaluated right after each rebuild,
  // inside the same queue, so two evaluations never run at once.
  try {
    await evaluateSegments(log);
    // People who just entered an audience may start a live journey.
    await enterJourneys(log);
  } catch (error) {
    log.error(`segment evaluation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Rebuilds now (in the queue) and resolves when done. Used after deleting
// data, so a forgotten person's profile is gone before we answer.
export function rebuildNow(log: Log): Promise<void> {
  return enqueue(() => rebuild(log));
}

// Called after each newly stored event. The first call starts a 2-second
// timer; calls while it is waiting do nothing, because that refresh will
// include their events too. So a burst of clicks costs one refresh.
export function scheduleProfileRefresh(log: Log): void {
  const space = currentSpace();
  if (timers.has(space.schema)) return;
  timers.set(space.schema, setTimeout(() => {
    timers.delete(space.schema);
    // A timer starts outside any request, so it carries its sandbox along.
    runInSpace(space, () => enqueue(() => rebuild(log))).catch(() => undefined);
  }, REFRESH_DELAY_MS));
}

// Runs a refresh that is still waiting on its 2-second timer, now, and
// resolves when it is done. Reports call this first (server.ts), so they
// count every stored signal even on a host that pauses the processor
// between requests (Cloud Run when it bills per request): there the timer
// may not fire until the next visit. With nothing waiting it costs nothing.
export function refreshIfWaiting(log: Log): Promise<void> {
  const space = currentSpace();
  const timer = timers.get(space.schema);
  if (!timer) return Promise.resolve();
  clearTimeout(timer);
  timers.delete(space.schema);
  return enqueue(() => rebuild(log));
}

// Evaluates one segment (or all) in the same queue as rebuilds, so it never
// runs at the same time as another evaluation. Resolves when it is done.
export function queueSegmentEvaluation(log: Log, segmentId?: string): Promise<void> {
  return enqueue(() => evaluateSegments(log, segmentId));
}
