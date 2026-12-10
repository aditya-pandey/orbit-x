// GET /api/people: one row per person, with every visitor ID we know is theirs
// and how often they clicked. The Live events page shows this list.
// Adobe equivalent: a small version of what Identity Service works out.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { parseLimit } from "./events.ts";
import { primaryConversionEvent } from "./reports.ts";
import { EVENT_IS_TEST, wantsTest } from "../traffic.ts";

// GET /api/people: one row per person, with every linked device/visitor ID
// and connected app (source_id) stitched together.
const listPeopleSql = () => `
  SELECT COALESCE(p.member_number, e.visitor_id::text)        AS id,
         p.member_number                                      AS "memberNumber",
         COALESCE(array_agg(DISTINCT e.visitor_id::text) FILTER (WHERE e.visitor_id IS NOT NULL), ARRAY[]::text[]) AS "visitorIds",
         COALESCE(array_agg(DISTINCT e.source_id) FILTER (WHERE e.source_id IS NOT NULL), ARRAY[]::text[]) AS "sourcesUsed",
         count(e.id)::int                                     AS events,
         (count(*) FILTER (WHERE e.type = '${primaryConversionEvent()}'))::int AS clicks,
         max(e.event_time)                                    AS "lastSeen"
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
  GROUP BY 1, 2
  -- A person is test traffic when every one of their events is ($2).
  HAVING bool_and(${EVENT_IS_TEST}) = $2
  ORDER BY max(e.event_time) DESC
  LIMIT $1`;

export async function peopleRoutes(app: FastifyInstance): Promise<void> {
  // Real people by default; ?traffic=test lists only test people.
  app.get<{ Querystring: { limit?: string; traffic?: string } }>("/api/people", async (request, reply) => {
    const test = wantsTest(request.query.traffic);
    if (test === null) return reply.code(400).send({ error: { code: "INVALID_TRAFFIC", message: "traffic must be real or test" } });
    const limit = parseLimit(request.query.limit);
    const result = await pool.query(listPeopleSql(), [limit, test]);
    return { people: result.rows };
  });
}
