// GET /api/rejected: the most recent requests /collect refused, with the
// reason and the raw body exactly as it arrived. Shown on the Live events page.
// Adobe equivalent: error diagnostics for failed ingestion.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { parseLimit } from "./events.ts";

const LIST_REJECTED_SQL = `
  SELECT id,
         received_at AS "receivedAt",
         reason_code AS "reasonCode",
         reason,
         raw_body    AS "rawBody"
  FROM events_rejected
  ORDER BY received_at DESC
  LIMIT $1`;

export async function rejectedRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { limit?: string } }>("/api/rejected", async (request) => {
    const limit = parseLimit(request.query.limit);
    const result = await pool.query(LIST_REJECTED_SQL, [limit]);
    return { rejected: result.rows };
  });
}
