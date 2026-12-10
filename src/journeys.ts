// Journeys: the shape of a step (a JSON Schema), how steps read in plain
// words, and the engine that moves people through live journeys.
// Adobe equivalent: Journey Optimizer (audience-qualification journeys).
//
// How it runs:
//   1. After every segment evaluation, people who just entered a live
//      journey's audience start a run (enterJourneys); a matching live event
//      starts runs of event journeys (triggerEventJourneys).
//   2. Every 5 seconds, runs whose person reached the journey's goal leave
//      as "converted" (convertGoalRuns), then runs that are due move forward,
//      step by step, until they reach a wait or the end (runDueJourneys).
//
// Steps can branch: a branch step has a "yes" and a "no" path of its own
// steps (a random split is a branch too). Paths don't join up again: a run
// that reaches the end of a path has finished. A run's place is its step
// key, e.g. "2/yes/0" (see migrations/017).

import { pool } from "./db.ts";
import { forEachSpace } from "./spaces.ts";

// ---------- The shape of a journey's steps ----------

const UUID = { type: "string", format: "uuid" } as const;
const EVENT_TYPE = { type: "string", pattern: "^[a-z0-9._-]{1,80}$" } as const;
const MAX_DEPTH = 2; // a branch inside a branch, but no deeper

const simpleSteps = [
  {
    type: "object", required: ["kind", "amount", "unit"], additionalProperties: false,
    properties: {
      kind: { const: "wait" },
      amount: { type: "integer", minimum: 1, maximum: 1000 },
      // seconds exist so journeys can be tested without waiting a day
      unit: { enum: ["seconds", "minutes", "hours", "days"] },
    },
  },
  {
    type: "object", required: ["kind", "test", "expect"], additionalProperties: false,
    properties: { kind: { const: "check" }, test: { const: "is_member" }, expect: { type: "boolean" } },
  },
  {
    type: "object", required: ["kind", "test", "segmentId", "expect"], additionalProperties: false,
    properties: { kind: { const: "check" }, test: { const: "in_audience" }, segmentId: UUID, expect: { type: "boolean" } },
  },
  {
    type: "object", required: ["kind", "test", "eventType", "expect"], additionalProperties: false,
    properties: { kind: { const: "check" }, test: { const: "did_event" }, eventType: EVENT_TYPE, expect: { type: "boolean" } },
  },
  {
    type: "object", required: ["kind", "offerId", "days"], additionalProperties: false,
    properties: { kind: { const: "show_offer" }, offerId: UUID, days: { type: "integer", minimum: 1, maximum: 90 } },
  },
  {
    type: "object", required: ["kind", "channel", "subject"], additionalProperties: false,
    properties: {
      kind: { const: "message" },
      channel: { enum: ["in_app", "push", "email", "sms"] },
      subject: { type: "string", minLength: 1, maxLength: 120 },
    },
  },
] as const;

// What a branch asks. "random" sends percent% of people down the yes path.
const conditionSchema = {
  oneOf: [
    { type: "object", required: ["test"], additionalProperties: false, properties: { test: { const: "is_member" } } },
    { type: "object", required: ["test", "segmentId"], additionalProperties: false, properties: { test: { const: "in_audience" }, segmentId: UUID } },
    { type: "object", required: ["test", "eventType"], additionalProperties: false, properties: { test: { const: "did_event" }, eventType: EVENT_TYPE } },
    { type: "object", required: ["test", "percent"], additionalProperties: false, properties: { test: { const: "random" }, percent: { type: "integer", minimum: 1, maximum: 99 } } },
  ],
} as const;

// Written out level by level (not with a self-reference), so the nesting
// limit is part of the shape itself.
function stepList(depth: number, minItems: number): Record<string, unknown> {
  const branch = depth < MAX_DEPTH
    ? [{
        type: "object", required: ["kind", "condition", "yes", "no"], additionalProperties: false,
        properties: {
          kind: { const: "branch" },
          condition: conditionSchema,
          yes: stepList(depth + 1, 0),
          no: stepList(depth + 1, 0),
        },
      }]
    : [];
  return { type: "array", minItems, maxItems: 12, items: { oneOf: [...simpleSteps, ...branch] } };
}

export const stepsSchema = stepList(0, 1);

type Unit = "seconds" | "minutes" | "hours" | "days";
export type Condition =
  | { test: "is_member" }
  | { test: "in_audience"; segmentId: string }
  | { test: "did_event"; eventType: string }
  | { test: "random"; percent: number };
export type Step =
  | { kind: "wait"; amount: number; unit: Unit }
  | { kind: "check"; test: "is_member"; expect: boolean }
  | { kind: "check"; test: "in_audience"; segmentId: string; expect: boolean }
  | { kind: "check"; test: "did_event"; eventType: string; expect: boolean }
  | { kind: "show_offer"; offerId: string; days: number }
  | { kind: "message"; channel: "in_app" | "push" | "email" | "sms"; subject: string }
  | { kind: "branch"; condition: Condition; yes: Step[]; no: Step[] };

// ---------- Step keys: where a run is ----------

// "2/yes/0" → the first step of the yes path of the branch at step 2.
// Returns undefined past the end of a path (the run has finished).
export function stepAt(steps: Step[], key: string): Step | undefined {
  const parts = key.split("/");
  let list: Step[] = steps;
  for (let i = 0; i < parts.length; i += 2) {
    const step: Step | undefined = list[Number(parts[i])];
    if (i === parts.length - 1) return step;
    if (!step || step.kind !== "branch") return undefined;
    list = parts[i + 1] === "yes" ? step.yes : step.no;
  }
  return undefined;
}

// The step after this one on the same path.
export function nextKey(key: string): string {
  const parts = key.split("/");
  parts[parts.length - 1] = String(Number(parts.at(-1)) + 1);
  return parts.join("/");
}

const topIndex = (key: string) => Number(key.split("/")[0]);

// Every step with its key, depth first (for checking references and counts).
export function walkSteps(steps: Step[], visit: (step: Step, key: string) => void, prefix = ""): void {
  steps.forEach((step, i) => {
    const key = prefix ? `${prefix}/${i}` : String(i);
    visit(step, key);
    if (step.kind === "branch") {
      walkSteps(step.yes, visit, `${key}/yes`);
      walkSteps(step.no, visit, `${key}/no`);
    }
  });
}

const UNIT_MS: Record<Unit, number> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

// ---------- Plain words ----------

// Names for the IDs a step can mention, so a step reads as a sentence.
export type Names = { segments: Map<string, string>; offers: Map<string, string> };

const EVENT_WORDS: Record<string, string> = {
  "screen.viewed": "viewed a screen",
  "task.started": "started a task",
  "task.completed": "completed a task",
  "task.abandoned": "dropped off a task",
  "leave.applied": "applied for leave",
  "leave.decided": "had leave decided",
  "request.committed": "committed an approval",
  "meeting.booked": "booked a meeting",
  "page.viewed": "viewed a page",
  "link.clicked": "clicked a link",
  "form.submitted": "submitted a form",
  "user.identified": "been identified",
  "nudge.displayed": "been shown a nudge",
  "nudge.clicked": "clicked a nudge",
  "offer.displayed": "been shown a nudge",
  "offer.clicked": "clicked a nudge",
  "order.completed": "ordered",
};

function plural(amount: number, unit: Unit): string {
  return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
}

export function describeCondition(condition: Condition, names: Names): string {
  switch (condition.test) {
    case "is_member":
      return "Are they a member?";
    case "in_audience":
      return `Are they in "${names.segments.get(condition.segmentId) ?? "a deleted audience"}"?`;
    case "did_event":
      return `Have they ${EVENT_WORDS[condition.eventType] ?? `done ${condition.eventType}`} since starting?`;
    case "random":
      return `Random split: ${condition.percent}% / ${100 - condition.percent}%`;
  }
}

export function describeStep(step: Step, names: Names): string {
  switch (step.kind) {
    case "branch":
      return describeCondition(step.condition, names);
    case "wait":
      return `Wait ${plural(step.amount, step.unit)}`;
    case "check": {
      const only = "Carry on only if they";
      if (step.test === "is_member") return `${only} ${step.expect ? "are" : "are not"} a member`;
      if (step.test === "in_audience") {
        const name = names.segments.get(step.segmentId) ?? "a deleted audience";
        return `${only} ${step.expect ? "are" : "are not"} in "${name}"`;
      }
      return `${only} ${step.expect ? "have" : "have not"} ${EVENT_WORDS[step.eventType] ?? step.eventType} since starting`;
    }
    case "show_offer":
      return `Show the "${names.offers.get(step.offerId) ?? "deleted"}" offer for ${step.days} day${step.days === 1 ? "" : "s"}`;
    case "message":
      return `Send ${step.channel === "email" ? "an email" : "a text"}: "${step.subject}" (simulated)`;
  }
}

export async function loadNames(): Promise<Names> {
  const [segments, offers] = await Promise.all([
    pool.query<{ id: string; name: string }>("SELECT id, name FROM segments"),
    pool.query<{ id: string; name: string }>("SELECT id, name FROM offers"),
  ]);
  return {
    segments: new Map(segments.rows.map((row) => [row.id, row.name])),
    offers: new Map(offers.rows.map((row) => [row.id, row.name])),
  };
}

// ---------- Who a run's person is now ----------

// A run remembers the person as they entered. An unknown visitor who later
// signs in is folded into the member's profile, so checks first look up
// which profile now holds that ID. Parameter $1 is the run's person_id.
const CURRENT_PERSON = `
  COALESCE(
    (SELECT pr.person_id FROM profiles pr
      WHERE pr.person_id = $1 OR $1 = ANY (pr.visitor_ids)
      ORDER BY (pr.person_id = $1) DESC
      LIMIT 1),
    $1)`;

async function currentPerson(personId: string): Promise<string> {
  const result = await pool.query<{ person: string }>(`SELECT ${CURRENT_PERSON} AS person`, [personId]);
  return result.rows[0]?.person ?? personId;
}

async function checkPasses(step: Extract<Step, { kind: "check" }>, personId: string, enteredAt: Date): Promise<boolean> {
  return (await conditionHolds(step, personId, enteredAt, "")) === step.expect;
}

// A random split uses the run's id, so the same run always takes the same path.
function randomBucket(runId: string): number {
  let h = 2166136261;
  for (let i = 0; i < runId.length; i++) h = Math.imul(h ^ runId.charCodeAt(i), 16777619);
  return (h >>> 0) % 100;
}

async function conditionHolds(step: Condition, personId: string, enteredAt: Date, runId: string): Promise<boolean> {
  if (step.test === "random") return randomBucket(runId) < step.percent;
  const person = await currentPerson(personId);
  let answer: boolean;
  if (step.test === "is_member") {
    // A member is anyone with a member number or customer ID on their profile.
    const result = await pool.query("SELECT 1 FROM profiles WHERE person_id = $1 AND member_number IS NOT NULL", [person]);
    answer = (result.rowCount ?? 0) > 0;
  } else if (step.test === "in_audience") {
    const result = await pool.query(
      "SELECT 1 FROM segment_members WHERE segment_id = $1 AND person_id = $2 AND exited_at IS NULL",
      [step.segmentId, person],
    );
    answer = (result.rowCount ?? 0) > 0;
  } else {
    // Counted from the data view, so double-clicks don't matter here either.
    const result = await pool.query(
      `SELECT 1 FROM analytics_events
        WHERE person_id = $1 AND type = $2 AND NOT is_repeat AND event_time >= $3 LIMIT 1`,
      [person, step.eventType, enteredAt],
    );
    answer = (result.rowCount ?? 0) > 0;
  }
  return answer;
}

// ---------- The engine ----------

type Log = { info: (message: string) => void; error: (message: string) => void };

// People who entered a live journey's audience after it was published start
// a run. NOT EXISTS stops the same stay in the audience starting twice; the
// unique index stops two active runs for one person.
const ENTER_SQL = `
  INSERT INTO journey_runs (journey_id, person_id, is_test)
  SELECT j.id, m.person_id, m.is_test
  FROM journeys j
  JOIN segment_members m
    ON m.segment_id = j.entry_segment_id AND m.exited_at IS NULL AND m.entered_at >= j.published_at
  WHERE j.status = 'live'
    AND NOT EXISTS (SELECT 1 FROM journey_runs r
                     WHERE r.journey_id = j.id AND r.person_id = m.person_id AND r.entered_at >= m.entered_at)
  ON CONFLICT DO NOTHING
  RETURNING id`;

export async function enterJourneys(log: Log): Promise<void> {
  const result = await pool.query(ENTER_SQL);
  if (result.rowCount) log.info(`journeys: ${result.rowCount} new run(s) started`);
}

// Event-triggered journeys (F7): starts a run immediately when a matching
// event arrives. The partial unique index on (journey_id, trigger_event_id)
// guarantees retries never create duplicate runs.
// Only live events start event journeys. An event that happened more than an
// hour ago (a late delivery, a replay, an imported backfill) is stored and
// counted, but reacting to it now would message someone about something
// they did weeks ago.
const LIVE_EVENT_WINDOW_MS = 60 * 60 * 1000;

export async function triggerEventJourneys(
  eventId: string,
  eventType: string,
  personId: string,
  isTest: boolean,
  log: Log,
  eventTime: Date = new Date(),
): Promise<void> {
  if (Date.now() - eventTime.getTime() > LIVE_EVENT_WINDOW_MS) return;
  const result = await pool.query(
    `INSERT INTO journey_runs (journey_id, person_id, is_test, trigger_event_id)
     SELECT j.id, $2, $3, $1
       FROM journeys j
      WHERE j.status = 'live'
        AND j.trigger_type = 'event'
        AND j.trigger_event_type = $4
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [eventId, personId, isTest, eventType],
  );
  if (result.rowCount) log.info(`journeys: ${result.rowCount} event-triggered run(s) started for ${eventType}`);
}

type DueRun = {
  id: string; person_id: string; step_index: number; step_key: string;
  step_started_at: Date; entered_at: Date; steps: Step[]; journey_name: string;
};

const DUE_SQL = `
  SELECT r.id, r.person_id, r.step_index, r.step_key, r.step_started_at, r.entered_at, j.steps, j.name AS journey_name
  FROM journey_runs r JOIN journeys j ON j.id = r.journey_id
  WHERE r.status = 'active' AND j.status = 'live' AND r.next_run_at <= now()
  ORDER BY r.next_run_at
  LIMIT 200`;

async function writeLog(runId: string, key: string, outcome: string, detail = ""): Promise<void> {
  await pool.query(
    "INSERT INTO journey_log (run_id, step_index, step_key, outcome, detail) VALUES ($1, $2, $3, $4, $5)",
    [runId, topIndex(key), key, outcome, detail],
  );
}

// Each update says "AND status = 'active'", so a run that was stopped while
// it was being worked on is left alone.
async function endRun(runId: string, key: string, status: "completed" | "exited"): Promise<void> {
  await pool.query(
    "UPDATE journey_runs SET status = $2, step_index = $3, step_key = $4, ended_at = now() WHERE id = $1 AND status = 'active'",
    [runId, status, topIndex(key), key],
  );
}

async function moveRun(runId: string, key: string, stepStarted: Date, nextRunAt: Date | null): Promise<void> {
  await pool.query(
    "UPDATE journey_runs SET step_index = $2, step_key = $3, step_started_at = $4, next_run_at = COALESCE($5, now()) WHERE id = $1 AND status = 'active'",
    [runId, topIndex(key), key, stepStarted, nextRunAt],
  );
}

// Moves one run forward until it reaches a wait that isn't over, or the end
// of its path. The guard stops a run looping forever on a broken journey.
async function advanceRun(run: DueRun, names: Names): Promise<void> {
  let key = run.step_key;
  let stepStarted = new Date(run.step_started_at);
  for (let guard = 0; guard < 100; guard += 1) {
    const step = stepAt(run.steps, key);
    if (!step) {
      await endRun(run.id, key, "completed");
      await writeLog(run.id, key, "completed");
      return;
    }
    if (step.kind === "wait") {
      const dueAt = new Date(stepStarted.getTime() + step.amount * UNIT_MS[step.unit]);
      if (Date.now() < dueAt.getTime()) {
        await moveRun(run.id, key, stepStarted, dueAt);
        return;
      }
      await writeLog(run.id, key, "waited", describeStep(step, names));
    } else if (step.kind === "check") {
      if (!(await checkPasses(step, run.person_id, new Date(run.entered_at)))) {
        await endRun(run.id, key, "exited");
        await writeLog(run.id, key, "left", describeStep(step, names));
        return;
      }
      await writeLog(run.id, key, "passed", describeStep(step, names));
    } else if (step.kind === "branch") {
      const yes = await conditionHolds(step.condition, run.person_id, new Date(run.entered_at), run.id);
      const label = step.condition.test === "random" ? (yes ? "A" : "B") : (yes ? "yes" : "no");
      await writeLog(run.id, key, "branched", `${describeStep(step, names)} Took the ${label} path.`);
      key = `${key}/${yes ? "yes" : "no"}/0`;
      stepStarted = new Date();
      await moveRun(run.id, key, stepStarted, null);
      continue;
    } else if (step.kind === "show_offer") {
      const person = await currentPerson(run.person_id);
      await pool.query(
        "INSERT INTO journey_offers (run_id, person_id, offer_id, ends_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))",
        [run.id, person, step.offerId, step.days],
      );
      await writeLog(run.id, key, "offer shown", describeStep(step, names));
    } else {
      // Simulated: nothing is sent. Real email or SMS needs a provider and
      // the person's consent, which belong to going live.
      await writeLog(run.id, key, "message", `Would send ${step.channel === "email" ? "email" : "text"}: "${step.subject}"`);
    }
    key = nextKey(key);
    stepStarted = new Date();
    await moveRun(run.id, key, stepStarted, null);
  }
}

// ---------- Goals ----------

// Runs whose person did the journey's goal event after starting. The person
// is looked up the same way checks do (a visitor may have signed in since).
const GOAL_SQL = `
  WITH hit AS (
    SELECT r.id
    FROM journey_runs r JOIN journeys j ON j.id = r.journey_id
    WHERE r.status = 'active' AND j.status = 'live' AND j.goal_event_type IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM analytics_events ae
        WHERE ae.type = j.goal_event_type AND NOT ae.is_repeat AND ae.event_time >= r.entered_at
          AND ae.person_id = COALESCE(
                (SELECT pr.person_id FROM profiles pr
                  WHERE pr.person_id = r.person_id OR r.person_id = ANY (pr.visitor_ids)
                  ORDER BY (pr.person_id = r.person_id) DESC LIMIT 1),
                r.person_id))
    LIMIT 500
  )
  UPDATE journey_runs r SET status = 'converted', ended_at = now()
  FROM hit WHERE r.id = hit.id AND r.status = 'active'
  RETURNING r.id, r.step_key`;

// Reaching the goal ends the run and takes its offers off the site: nobody
// should be reminded about a basket they've already ordered.
export async function convertGoalRuns(log: Log): Promise<number> {
  const converted = await pool.query<{ id: string; step_key: string }>(GOAL_SQL);
  for (const run of converted.rows) {
    await pool.query("UPDATE journey_offers SET ends_at = now() WHERE run_id = $1 AND ends_at > now()", [run.id]);
    await writeLog(run.id, run.step_key, "goal reached", "Did the journey's goal, so left the journey");
  }
  if (converted.rowCount) log.info(`journeys: ${converted.rowCount} run(s) reached their goal`);
  return converted.rowCount ?? 0;
}

// One tick in the current sandbox: goals first, then runs that are due.
export async function runDueJourneys(log: Log): Promise<void> {
  await convertGoalRuns(log);
  const due = await pool.query<DueRun>(DUE_SQL);
  if (due.rows.length === 0) return;
  const names = await loadNames();
  for (const run of due.rows) await advanceRun(run, names);
}

const TICK_MS = 5000;
let ticking = false;

// Every 5 seconds, a tick in every sandbox, one after another. If the last
// round is still working, this one is skipped; it will catch up.
export function startJourneyEngine(log: Log): void {
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    forEachSpace(log, "journey engine", () => runDueJourneys(log)).finally(() => {
      ticking = false;
    });
  }, TICK_MS);
}

// Stopping ends every active run and takes their offers off the website.
export async function stopJourney(journeyId: string): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const stopped = await client.query(
      "UPDATE journeys SET status = 'stopped', stopped_at = now() WHERE id = $1 AND status = 'live'",
      [journeyId],
    );
    if (!stopped.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query("UPDATE journey_runs SET status = 'stopped', ended_at = now() WHERE journey_id = $1 AND status = 'active'", [journeyId]);
    await client.query(
      `UPDATE journey_offers SET ends_at = now()
        WHERE ends_at > now() AND run_id IN (SELECT id FROM journey_runs WHERE journey_id = $1)`,
      [journeyId],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
