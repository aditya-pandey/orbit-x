// GET /api/journeys lists journeys with how many people are in each;
// GET /api/journeys/:id shows one as a tree of steps (branches included)
// with counts and recent activity; POST /api/journeys saves a draft; PUT
// edits a draft; POST .../duplicate copies any journey into a new draft (how
// a live journey is changed); POST .../publish and .../stop change its
// status; DELETE removes a draft or stopped journey.
// Adobe equivalent: Journey Optimizer's journey list, canvas and reports.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.ts";
import { describeStep, loadNames, stepsSchema, stopJourney, walkSteps, type Names, type Step } from "../journeys.ts";
import { listSchemas } from "../schemas.ts";

type Traffic = { traffic?: string };
type CreateBody = {
  name: string;
  description?: string;
  triggerType?: "audience" | "event";
  entrySegmentId?: string | null;
  triggerEventType?: string | null;
  goalEventType?: string | null;
  steps: Step[];
};
type JourneyRow = {
  id: string; name: string; description: string; status: string;
  triggerType: "audience" | "event"; triggerEventType: string | null;
  entrySegmentId: string | null; entrySegmentName: string | null; steps: Step[]; goalEventType: string | null;
  createdAt: Date; publishedAt: Date | null; stoppedAt: Date | null;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sendError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}

// Real people by default; traffic=test shows only test people (smoke tests).
function wantsTest(query: Traffic): boolean | null {
  if (query.traffic === undefined || query.traffic === "real") return false;
  return query.traffic === "test" ? true : null;
}

const JOURNEY_COLUMNS = `
  j.id, j.name, j.description, j.status, j.steps, j.goal_event_type AS "goalEventType",
  j.trigger_type AS "triggerType", j.trigger_event_type AS "triggerEventType",
  j.entry_segment_id AS "entrySegmentId", COALESCE(s.name, 'Event: ' || j.trigger_event_type) AS "entrySegmentName",
  j.created_at AS "createdAt", j.published_at AS "publishedAt", j.stopped_at AS "stoppedAt"`;

// Run counts by status, for the chosen traffic ($1).
const LIST_SQL = `
  SELECT ${JOURNEY_COLUMNS},
         (SELECT count(*) FILTER (WHERE r.status = 'active')    FROM journey_runs r WHERE r.journey_id = j.id AND r.is_test = $1)::int AS active,
         (SELECT count(*) FILTER (WHERE r.status = 'completed') FROM journey_runs r WHERE r.journey_id = j.id AND r.is_test = $1)::int AS completed,
         (SELECT count(*) FILTER (WHERE r.status = 'exited')    FROM journey_runs r WHERE r.journey_id = j.id AND r.is_test = $1)::int AS exited,
         (SELECT count(*) FILTER (WHERE r.status = 'converted') FROM journey_runs r WHERE r.journey_id = j.id AND r.is_test = $1)::int AS converted,
         (SELECT count(*) FROM journey_runs r WHERE r.journey_id = j.id AND r.is_test = $1)::int AS entered
  FROM journeys j LEFT JOIN segments s ON s.id = j.entry_segment_id
  ORDER BY (j.status = 'live') DESC, j.name`;

const ONE_SQL = `SELECT ${JOURNEY_COLUMNS} FROM journeys j LEFT JOIN segments s ON s.id = j.entry_segment_id WHERE j.id = $1`;

// Where people are: active runs waiting at each step, and runs that left at each step.
const STEP_COUNTS_SQL = `
  SELECT step_key AS "stepKey", status, count(*)::int AS people
  FROM journey_runs WHERE journey_id = $1 AND is_test = $2
  GROUP BY step_key, status`;

const RECENT_SQL = `
  SELECT r.person_id AS "personId", r.status, r.step_index AS "stepIndex", r.step_key AS "stepKey",
         r.entered_at AS "enteredAt", r.ended_at AS "endedAt", r.next_run_at AS "nextRunAt"
  FROM journey_runs r WHERE r.journey_id = $1 AND r.is_test = $2
  ORDER BY r.entered_at DESC LIMIT 30`;

const ACTIVITY_SQL = `
  SELECT l.at, r.person_id AS "personId", l.step_index AS "stepIndex", l.step_key AS "stepKey", l.outcome, l.detail
  FROM journey_log l JOIN journey_runs r ON r.id = l.run_id
  WHERE r.journey_id = $1 AND r.is_test = $2
  ORDER BY l.at DESC, l.id DESC LIMIT 30`;

function withText(journey: JourneyRow, names: Names) {
  return { ...journey, stepTexts: journey.steps.map((step) => describeStep(step, names)) };
}

type Count = { stepKey: string; status: string; people: number };

// The steps as a tree for the canvas: each with its key, its words, and how
// many people are waiting there, left there, or reached the goal there. A
// branch also says how many took each path (runs whose key is on that path).
function stepTree(steps: Step[], counts: Count[], names: Names, prefix = ""): unknown[] {
  const at = (key: string, status: string) => counts.filter((c) => c.stepKey === key && c.status === status).reduce((n, c) => n + c.people, 0);
  const onPath = (path: string) => counts.filter((c) => c.stepKey.startsWith(`${path}/`)).reduce((n, c) => n + c.people, 0);
  return steps.map((step, i) => {
    const key = prefix ? `${prefix}/${i}` : String(i);
    const node: Record<string, unknown> = {
      key, kind: step.kind, text: describeStep(step, names), step,
      here: at(key, "active"), leftHere: at(key, "exited"), convertedHere: at(key, "converted"),
    };
    if (step.kind === "branch") {
      node.yes = stepTree(step.yes, counts, names, `${key}/yes`);
      node.no = stepTree(step.no, counts, names, `${key}/no`);
      node.tookYes = onPath(`${key}/yes`);
      node.tookNo = onPath(`${key}/no`);
      // People who finished at the end of each path.
      node.yesFinished = at(`${key}/yes/${step.yes.length}`, "completed");
      node.noFinished = at(`${key}/no/${step.no.length}`, "completed");
    }
    return node;
  });
}

function knownEventTypes(): Set<string> {
  return new Set(listSchemas().map((s) => s.type));
}

// The schema checks the shape; this checks that the audiences and offers a
// journey mentions really exist (JSON can't have foreign keys).
function missingReferences(body: CreateBody, names: Names): string[] {
  const missing: string[] = [];
  if ((body.triggerType ?? "audience") === "audience" && body.entrySegmentId && !names.segments.has(body.entrySegmentId)) {
    missing.push(`audience ${body.entrySegmentId}`);
  }
  walkSteps(body.steps, (step, key) => {
    const where = `step ${key}`;
    if (step.kind === "check" && step.test === "in_audience" && !names.segments.has(step.segmentId)) missing.push(`${where}: audience ${step.segmentId}`);
    if (step.kind === "branch" && step.condition.test === "in_audience" && !names.segments.has(step.condition.segmentId)) missing.push(`${where}: audience ${step.condition.segmentId}`);
    if (step.kind === "show_offer" && !names.offers.has(step.offerId)) missing.push(`${where}: offer ${step.offerId}`);
  });
  return missing;
}

function checkId(request: FastifyRequest<{ Params: { id: string } }>): string | null {
  const id = request.params.id.toLowerCase();
  return UUID_PATTERN.test(id) ? id : null;
}

const journeyBodySchema = {
  type: "object",
  required: ["name", "steps"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    description: { type: "string", maxLength: 300 },
    triggerType: { enum: ["audience", "event"] },
    entrySegmentId: { type: ["string", "null"], format: "uuid" },
    triggerEventType: { type: ["string", "null"], pattern: "^[a-z0-9._-]{1,80}$" },
    goalEventType: { type: ["string", "null"], pattern: "^[a-z0-9._-]{1,80}$" },
    steps: stepsSchema,
  },
};

type Problem = { code: string; message: string };

// Everything the shape can't check: a trigger, real event types, and
// audiences and offers that exist (JSON can't have foreign keys).
async function checkBody(request: FastifyRequest<{ Body: CreateBody }>): Promise<Problem | null> {
  if (request.validationError) return { code: "INVALID_JOURNEY", message: request.validationError.message };
  const b = request.body;
  if (!b.name.trim()) return { code: "INVALID_JOURNEY", message: "name must not be blank" };
  const triggerType = b.triggerType ?? "audience";
  if (triggerType === "audience" && !b.entrySegmentId) return { code: "INVALID_JOURNEY", message: "audience-triggered journeys require entrySegmentId" };
  if (triggerType === "event" && !b.triggerEventType) return { code: "INVALID_JOURNEY", message: "event-triggered journeys require triggerEventType" };
  const types = knownEventTypes();
  const unknownTypes: string[] = [];
  if (triggerType === "event" && b.triggerEventType && !types.has(b.triggerEventType)) unknownTypes.push(b.triggerEventType);
  if (b.goalEventType && !types.has(b.goalEventType)) unknownTypes.push(b.goalEventType);
  walkSteps(b.steps, (step) => {
    if (step.kind === "check" && step.test === "did_event" && !types.has(step.eventType)) unknownTypes.push(step.eventType);
    if (step.kind === "branch" && step.condition.test === "did_event" && !types.has(step.condition.eventType)) unknownTypes.push(step.condition.eventType);
  });
  if (unknownTypes.length) return { code: "UNKNOWN_EVENT_TYPE", message: `not a known event type: ${[...new Set(unknownTypes)].join(", ")}` };
  const missing = missingReferences(b, await loadNames());
  if (missing.length) return { code: "UNKNOWN_REFERENCE", message: `not found: ${missing.join(", ")}` };
  return null;
}

async function oneWithText(id: string) {
  const [found, names] = await Promise.all([pool.query<JourneyRow>(ONE_SQL, [id]), loadNames()]);
  const journey = found.rows[0];
  if (!journey) throw new Error("journey was not saved");
  return withText(journey, names);
}

// 23505: Postgres's code for "this would break a UNIQUE rule".
function nameTaken(reply: FastifyReply, error: unknown, name: string): FastifyReply {
  if ((error as { code?: string }).code === "23505") return sendError(reply, 409, "JOURNEY_NAME_TAKEN", `a journey called "${name}" already exists`);
  throw error;
}

export async function journeysRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Traffic }>("/api/journeys", async (request, reply) => {
    const test = wantsTest(request.query);
    if (test === null) return sendError(reply, 400, "INVALID_TRAFFIC", "traffic must be real or test");
    const [result, names] = await Promise.all([pool.query(LIST_SQL, [test]), loadNames()]);
    return { journeys: result.rows.map((row) => withText(row, names)) };
  });

  app.get<{ Params: { id: string }; Querystring: Traffic }>("/api/journeys/:id", async (request, reply) => {
    const test = wantsTest(request.query);
    if (test === null) return sendError(reply, 400, "INVALID_TRAFFIC", "traffic must be real or test");
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    const found = await pool.query<JourneyRow>(ONE_SQL, [id]);
    const journey = found.rows[0];
    if (!journey) return sendError(reply, 404, "JOURNEY_NOT_FOUND", `no journey with ID ${id}`);
    const [counts, recent, activity, names] = await Promise.all([
      pool.query<Count>(STEP_COUNTS_SQL, [id, test]),
      pool.query(RECENT_SQL, [id, test]),
      pool.query(ACTIVITY_SQL, [id, test]),
      loadNames(),
    ]);
    const total = (status: string) => counts.rows.filter((c) => c.status === status).reduce((sum, c) => sum + c.people, 0);
    return {
      journey: withText(journey, names),
      tree: stepTree(journey.steps, counts.rows, names),
      // Finished at the end of the main path (branch paths count their own).
      endFinished: counts.rows.filter((c) => c.stepKey === String(journey.steps.length) && c.status === "completed").reduce((n, c) => n + c.people, 0),
      totals: {
        entered: counts.rows.reduce((sum, c) => sum + c.people, 0), active: total("active"), completed: total("completed"),
        exited: total("exited"), stopped: total("stopped"), converted: total("converted"),
      },
      recentRuns: recent.rows,
      activity: activity.rows,
    };
  });

  app.post<{ Body: CreateBody }>("/api/journeys", { attachValidation: true, schema: { body: journeyBodySchema } }, async (request, reply) => {
    const problem = await checkBody(request);
    if (problem) return sendError(reply, 400, problem.code, problem.message);
    const b = request.body;
    const triggerType = b.triggerType ?? "audience";
    try {
      const created = await pool.query<{ id: string }>(
        `INSERT INTO journeys (name, description, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [b.name.trim(), b.description?.trim() ?? "", triggerType, triggerType === "audience" ? b.entrySegmentId : null,
          triggerType === "event" ? b.triggerEventType : null, b.goalEventType ?? null, JSON.stringify(b.steps)],
      );
      return reply.code(201).send({ journey: await oneWithText(created.rows[0]!.id) });
    } catch (error) {
      return nameTaken(reply, error, b.name.trim());
    }
  });

  // Only drafts can be edited: a live journey has people part-way through
  // its steps, and changing the steps under them would lose their place.
  app.put<{ Params: { id: string }; Body: CreateBody }>("/api/journeys/:id", { attachValidation: true, schema: { body: journeyBodySchema } }, async (request, reply) => {
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    const problem = await checkBody(request);
    if (problem) return sendError(reply, 400, problem.code, problem.message);
    const b = request.body;
    const triggerType = b.triggerType ?? "audience";
    try {
      const updated = await pool.query(
        `UPDATE journeys SET name = $2, description = $3, trigger_type = $4, entry_segment_id = $5,
           trigger_event_type = $6, goal_event_type = $7, steps = $8
         WHERE id = $1 AND status = 'draft'`,
        [id, b.name.trim(), b.description?.trim() ?? "", triggerType, triggerType === "audience" ? b.entrySegmentId : null,
          triggerType === "event" ? b.triggerEventType : null, b.goalEventType ?? null, JSON.stringify(b.steps)],
      );
      if (!updated.rowCount) {
        const exists = await pool.query("SELECT 1 FROM journeys WHERE id = $1", [id]);
        return exists.rowCount
          ? sendError(reply, 409, "NOT_A_DRAFT", "only a draft can be edited; duplicate a live journey to change it")
          : sendError(reply, 404, "JOURNEY_NOT_FOUND", `no journey with ID ${id}`);
      }
      return { journey: await oneWithText(id) };
    } catch (error) {
      return nameTaken(reply, error, b.name.trim());
    }
  });

  // Copies a journey into a new draft (Adobe: a new journey version).
  app.post<{ Params: { id: string }; Body: { name?: string } }>("/api/journeys/:id/duplicate", async (request, reply) => {
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    const source = await pool.query<{ name: string }>("SELECT name FROM journeys WHERE id = $1", [id]);
    if (!source.rows[0]) return sendError(reply, 404, "JOURNEY_NOT_FOUND", `no journey with ID ${id}`);
    const wanted = typeof request.body?.name === "string" ? request.body.name.trim().slice(0, 80) : "";
    // "Name (v2)", "Name (v3)"... the first free one.
    const base = source.rows[0].name.replace(/ \(v\d+\)$/, "");
    let name = wanted;
    if (!name) {
      const taken = new Set((await pool.query<{ name: string }>("SELECT name FROM journeys WHERE name LIKE $1", [`${base}%`])).rows.map((r) => r.name));
      for (let v = 2; v < 100 && !name; v++) if (!taken.has(`${base} (v${v})`)) name = `${base} (v${v})`.slice(0, 80);
    }
    try {
      const copy = await pool.query<{ id: string }>(
        `INSERT INTO journeys (name, description, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps)
         SELECT $2, description, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps FROM journeys WHERE id = $1
         RETURNING id`,
        [id, name],
      );
      return reply.code(201).send({ journey: await oneWithText(copy.rows[0]!.id) });
    } catch (error) {
      return nameTaken(reply, error, name);
    }
  });

  // Publishing starts the journey for people who enter its audience from now
  // on. People already in the audience don't start (Adobe: audience
  // qualification journeys work the same way).
  app.post<{ Params: { id: string } }>("/api/journeys/:id/publish", async (request, reply) => {
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    const result = await pool.query(
      "UPDATE journeys SET status = 'live', published_at = now() WHERE id = $1 AND status = 'draft'",
      [id],
    );
    if (!result.rowCount) return sendError(reply, 409, "NOT_A_DRAFT", "only a draft journey can be published");
    return { id, status: "live" };
  });

  app.post<{ Params: { id: string } }>("/api/journeys/:id/stop", async (request, reply) => {
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    if (!(await stopJourney(id))) return sendError(reply, 409, "NOT_LIVE", "only a live journey can be stopped");
    return { id, status: "stopped" };
  });

  // A live journey has to be stopped first, so nobody is dropped by accident.
  app.delete<{ Params: { id: string } }>("/api/journeys/:id", async (request, reply) => {
    const id = checkId(request);
    if (!id) return sendError(reply, 400, "INVALID_JOURNEY_ID", "a journey ID looks like a UUID");
    const result = await pool.query("DELETE FROM journeys WHERE id = $1 AND status <> 'live'", [id]);
    if (result.rowCount) return reply.code(204).send();
    const exists = await pool.query("SELECT 1 FROM journeys WHERE id = $1", [id]);
    return exists.rowCount
      ? sendError(reply, 409, "JOURNEY_IS_LIVE", "stop the journey before deleting it")
      : sendError(reply, 404, "JOURNEY_NOT_FOUND", `no journey with ID ${id}`);
  });
}
