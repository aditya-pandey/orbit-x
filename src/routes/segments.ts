// GET /api/segments lists segments with their sizes; GET /api/segments/:id
// shows one with its members; POST /api/segments creates one; POST
// /api/segments/preview counts who would match without saving anything.
// Adobe equivalent: Segmentation Service and the segment builder's estimate.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { pool } from "../db.ts";
import { describeRule, ruleSchema, ruleToSql, type Rule } from "../segments.ts";
import { queueSegmentEvaluation } from "../profiles.ts";

type Traffic = { traffic?: string };
type CreateBody = { name: string; description?: string; rule: Rule };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function sendError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}

// Real people by default; traffic=test shows only test people (smoke tests).
function wantsTest(query: Traffic): boolean | null {
  if (query.traffic === undefined || query.traffic === "real") return false;
  if (query.traffic === "test") return true;
  return null;
}

// size counts people in the segment now (no exited_at), of the chosen traffic.
const LIST_SQL = `
  SELECT s.id, s.name, s.description, s.rule,
         s.created_at AS "createdAt", s.evaluated_at AS "evaluatedAt",
         (SELECT count(*) FROM segment_members m
           WHERE m.segment_id = s.id AND m.exited_at IS NULL AND m.is_test = $1)::int AS size
  FROM segments s
  ORDER BY s.name`;

const MEMBERS_SQL = `
  SELECT m.person_id AS "personId", m.entered_at AS "enteredAt", m.exited_at AS "exitedAt"
  FROM segment_members m
  WHERE m.segment_id = $1 AND m.is_test = $2 AND m.exited_at IS NULL
  ORDER BY m.entered_at DESC, m.person_id
  LIMIT 100`;

const EXITS_SQL = `
  SELECT m.person_id AS "personId", m.entered_at AS "enteredAt", m.exited_at AS "exitedAt"
  FROM segment_members m
  WHERE m.segment_id = $1 AND m.is_test = $2 AND m.exited_at IS NOT NULL
  ORDER BY m.exited_at DESC
  LIMIT 20`;

type SegmentRow = { id: string; name: string; description: string; rule: Rule; size: number };

function withText<T extends { rule: Rule }>(segment: T): T & { ruleText: string } {
  return { ...segment, ruleText: describeRule(segment.rule) };
}

// Schema problems get our own code, so callers can tell a bad rule from other errors.
function validationProblem(request: FastifyRequest, reply: FastifyReply): FastifyReply | null {
  if (!request.validationError) return null;
  return sendError(reply, 400, "INVALID_SEGMENT", request.validationError.message);
}

export async function segmentsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Traffic }>("/api/segments", async (request, reply) => {
    const test = wantsTest(request.query);
    if (test === null) return sendError(reply, 400, "INVALID_TRAFFIC", "traffic must be real or test");
    const result = await pool.query<SegmentRow>(LIST_SQL, [test]);
    return { segments: result.rows.map(withText) };
  });

  app.get<{ Params: { id: string }; Querystring: Traffic }>("/api/segments/:id", async (request, reply) => {
    const test = wantsTest(request.query);
    if (test === null) return sendError(reply, 400, "INVALID_TRAFFIC", "traffic must be real or test");
    const id = request.params.id.toLowerCase();
    if (!UUID_PATTERN.test(id)) return sendError(reply, 400, "INVALID_SEGMENT_ID", "a segment ID looks like a UUID");
    const found = await pool.query<SegmentRow>(`SELECT * FROM (${LIST_SQL}) s WHERE s.id = $2`, [test, id]);
    const segment = found.rows[0];
    if (!segment) return sendError(reply, 404, "SEGMENT_NOT_FOUND", `no segment with ID ${id}`);
    const [members, exits] = await Promise.all([
      pool.query(MEMBERS_SQL, [id, test]),
      pool.query(EXITS_SQL, [id, test]),
    ]);
    return { segment: withText(segment), members: members.rows, recentExits: exits.rows };
  });

  // Counts who would match right now, straight from profiles and events.
  // Saves nothing (Adobe: the estimate shown while building a segment).
  app.post<{ Body: { rule: Rule }; Querystring: Traffic }>(
    "/api/segments/preview",
    {
      attachValidation: true,
      schema: { body: { type: "object", required: ["rule"], additionalProperties: false, properties: { rule: ruleSchema } } },
    },
    async (request, reply) => {
      const problem = validationProblem(request, reply);
      if (problem) return problem;
      const test = wantsTest(request.query);
      if (test === null) return sendError(reply, 400, "INVALID_TRAFFIC", "traffic must be real or test");
      const { sql, params } = ruleToSql(request.body.rule, 2);
      const result = await pool.query<{ people: number }>(
        `SELECT count(*)::int AS people FROM (${sql}) x WHERE x.is_test = $1`,
        [test, ...params],
      );
      return { people: result.rows[0]?.people ?? 0, ruleText: describeRule(request.body.rule) };
    },
  );

  app.post<{ Body: CreateBody }>(
    "/api/segments",
    {
      attachValidation: true,
      schema: {
        body: {
          type: "object",
          required: ["name", "rule"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80 },
            description: { type: "string", maxLength: 300 },
            rule: ruleSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const problem = validationProblem(request, reply);
      if (problem) return problem;
      const name = request.body.name.trim();
      if (!name) return sendError(reply, 400, "INVALID_SEGMENT", "name must not be blank");
      try {
        const created = await pool.query<{ id: string }>(
          "INSERT INTO segments (name, description, rule) VALUES ($1, $2, $3) RETURNING id",
          [name, request.body.description?.trim() ?? "", request.body.rule],
        );
        const id = created.rows[0]?.id;
        if (!id) throw new Error("segment was not created");
        // Work out its members straight away, so the answer includes its size.
        await queueSegmentEvaluation(request.log, id);
        const found = await pool.query<SegmentRow>(`SELECT * FROM (${LIST_SQL}) s WHERE s.id = $2`, [false, id]);
        const segment = found.rows[0];
        if (!segment) throw new Error("segment disappeared");
        return reply.code(201).send({ segment: withText(segment) });
      } catch (error) {
        // 23505 is Postgres's code for "this would break a UNIQUE rule".
        if ((error as { code?: string }).code === "23505") {
          return sendError(reply, 409, "SEGMENT_NAME_TAKEN", `a segment called "${name}" already exists`);
        }
        throw error;
      }
    },
  );

  // Deletes an audience nothing uses. Offers and journeys point at audiences
  // with ON DELETE CASCADE, so deleting a used one would silently delete
  // them too; this refuses instead and says what uses it. Its membership
  // history (segment_members) goes with it: worked-out data, not events.
  app.delete<{ Params: { id: string } }>("/api/segments/:id", async (request, reply) => {
    const id = request.params.id.toLowerCase();
    if (!UUID_PATTERN.test(id)) return sendError(reply, 400, "INVALID_SEGMENT_ID", "an audience ID looks like a UUID");
    const users = await pool.query<{ what: string; name: string }>(
      `SELECT 'offer' AS what, name FROM offers WHERE segment_id = $1
       UNION ALL
       SELECT 'journey', name FROM journeys
        WHERE entry_segment_id = $1 OR steps::text LIKE '%' || $1::text || '%'`,
      [id],
    );
    if (users.rows.length) {
      const list = users.rows.map((u) => `${u.what} "${u.name}"`).join(", ");
      return sendError(reply, 409, "SEGMENT_IN_USE", `used by ${list}; change those first`);
    }
    const result = await pool.query("DELETE FROM segments WHERE id = $1", [id]);
    if (!result.rowCount) return sendError(reply, 404, "SEGMENT_NOT_FOUND", `no audience with ID ${id}`);
    return reply.code(204).send();
  });
}
