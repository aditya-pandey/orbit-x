// GET /api/summary: the headline numbers for the console, in one query.
// Every count is real traffic only (src/traffic.ts), so these numbers agree
// with Analytics, Audiences, Identity and CDP. Test traffic is counted
// separately (testEvents, testProfiles) so you can see what was left out.
// Adobe equivalent: the overview cards on a Platform home or dataset page.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { EVENT_IS_TEST, PROFILE_IS_TEST } from "../traffic.ts";

// ::int because Postgres counts as bigint, which pg would return as text.
const SUMMARY_SQL = `
  WITH ev AS (
    SELECT e.ts, ${EVENT_IS_TEST} AS is_test
    FROM events e JOIN event_people p ON p.event_row_id = e.id
  ),
  pr AS (
    SELECT pr.member_number, pr.visitor_ids, ${PROFILE_IS_TEST} AS is_test
    FROM profiles pr
  )
  SELECT
    (SELECT count(*) FILTER (WHERE NOT is_test) FROM ev)::int                                   AS events,
    (SELECT count(*) FILTER (WHERE NOT is_test AND ts > now() - interval '24 hours') FROM ev)::int AS "eventsLast24h",
    (SELECT count(*) FILTER (WHERE is_test) FROM ev)::int                                       AS "testEvents",
    (SELECT count(*) FROM events_rejected)::int                                                 AS rejected,
    (SELECT count(*) FROM events_rejected WHERE received_at > now() - interval '24 hours')::int AS "rejectedLast24h",
    (SELECT count(*) FILTER (WHERE NOT is_test) FROM pr)::int                                   AS profiles,
    (SELECT count(*) FILTER (WHERE NOT is_test AND member_number IS NOT NULL) FROM pr)::int     AS members,
    (SELECT count(*) FILTER (WHERE NOT is_test AND member_number IS NULL) FROM pr)::int         AS anonymous,
    (SELECT COALESCE(sum(cardinality(visitor_ids)) FILTER (WHERE NOT is_test), 0) FROM pr)::int AS browsers,
    (SELECT count(*) FILTER (WHERE NOT is_test AND cardinality(visitor_ids) > 1) FROM pr)::int  AS "multiBrowser",
    (SELECT count(*) FILTER (WHERE is_test) FROM pr)::int                                       AS "testProfiles",
    (SELECT max(refreshed_at) FROM profiles)                                                    AS "profilesRefreshedAt"`;

export async function summaryRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/summary", async () => {
    const result = await pool.query(SUMMARY_SQL);
    return result.rows[0];
  });
}
