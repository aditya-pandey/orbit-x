// GET /api/events: returns the most recent events, newest arrival first,
// each with a "likely duplicate" flag and the member it belongs to, if known.
// The Live events page polls this. ?traffic=real or ?traffic=test shows only
// that kind (src/traffic.ts); the default, all, keeps it a full debugger.
// Adobe equivalent: roughly what Assurance reads to show live events.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { EVENT_IS_TEST } from "../traffic.ts";

const DEFAULT_LIMIT = 20;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

// Query strings are always text, so "?limit=5" arrives as "5".
// Anything that isn't a number falls back to the default; numbers are
// rounded down and clamped into range rather than rejected.
export function parseLimit(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  if (Number.isNaN(parsed)) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, parsed));
}

// likelyDuplicate: an earlier event from the same visitor, of the same type,
// happened within 1 second before this one. We only flag; nothing is deleted.
// The (event_time, id) comparison makes sure only the later of two
// same-instant events is flagged, never both.
// AS "camelCase" names the JSON fields the way JavaScript expects them.
const LIST_EVENTS_SQL = `
  SELECT e.id, e.type, e.ts, e.payload,
         e.event_id   AS "eventId",
         e.visitor_id AS "visitorId",
         e.source_id  AS "sourceId",
         e.client_ts  AS "clientTs",
         e.sent_at    AS "sentAt",
         e.event_time AS "eventTime",
         p.member_number AS "memberNumber",
         ${EVENT_IS_TEST} AS "isTest",
         EXISTS (
           SELECT 1 FROM events p
           WHERE p.visitor_id = e.visitor_id
             AND p.type = e.type
             AND p.event_time >= e.event_time - interval '1 second'
             AND (p.event_time, p.id) < (e.event_time, e.id)
         ) AS "likelyDuplicate"
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE $2 = 'all' OR ${EVENT_IS_TEST} = ($2 = 'test')
  ORDER BY e.ts DESC
  LIMIT $1`;

export async function eventsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { limit?: string; traffic?: string } }>("/api/events", async (request, reply) => {
    const limit = parseLimit(request.query.limit);
    const traffic = request.query.traffic ?? "all";
    if (!["all", "real", "test"].includes(traffic)) {
      return reply.code(400).send({ error: { code: "INVALID_TRAFFIC", message: "traffic must be all, real or test" } });
    }
    const result = await pool.query(LIST_EVENTS_SQL, [limit, traffic]);
    // Fastify turns the returned object into JSON; Dates become ISO strings.
    return { events: result.rows };
  });
}
