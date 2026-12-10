// GET /api/profiles lists the saved profiles; GET /api/profiles/:id finds one
// profile by member number or by any of its visitor IDs (with its segments), and
// GET /api/profiles/:id/events lists that person's events.
// Adobe equivalent: Real-Time Customer Profile, looked up by an identity.

import type { FastifyInstance, FastifyReply } from "fastify";
import { pool } from "../db.ts";
import { parseLimit } from "./events.ts";
import { PROFILE_IS_TEST, wantsTest } from "../traffic.ts";
import { forgetPerson } from "../privacy.ts";

// Reads the saved answer only. Nothing here works anything out from events,
// which is why it stays fast as the event log grows.
const PROFILE_COLUMNS = `
  person_id       AS id,
  member_number   AS "memberNumber",
  visitor_ids     AS "visitorIds",
  sources_used    AS "sourcesUsed",
  event_count     AS "eventCount",
  first_seen      AS "firstSeen",
  last_seen       AS "lastSeen",
  attributes,
  refreshed_at    AS "refreshedAt"`;

// Real or test profiles only ($2), so the list agrees with the headline numbers.
const LIST_PROFILES_SQL = `
  SELECT ${PROFILE_COLUMNS} FROM profiles pr
  WHERE ${PROFILE_IS_TEST} = $2
  ORDER BY last_seen DESC LIMIT $1`;

const FIND_BY_MEMBER_SQL = `
  SELECT ${PROFILE_COLUMNS} FROM profiles WHERE member_number = $1`;

// A visitor ID can be given whole or as its first 8+ characters (the short
// form the Live events page shows). The input is checked first, so it can
// only contain hex digits and dashes, never a LIKE wildcard.
const FIND_BY_VISITOR_SQL = `
  SELECT ${PROFILE_COLUMNS} FROM profiles
  WHERE EXISTS (SELECT 1 FROM unnest(visitor_ids) v WHERE v LIKE $1 || '%')
  LIMIT 1`;

// Adobe: the Segment membership tab of a profile.
const PERSON_SEGMENTS_SQL = `
  SELECT s.id AS "segmentId", s.name, m.entered_at AS "enteredAt", m.exited_at AS "exitedAt"
  FROM segment_members m JOIN segments s ON s.id = m.segment_id
  WHERE m.person_id = $1
  ORDER BY m.exited_at IS NOT NULL, m.entered_at DESC`;

// The person's own events, newest first, using the live identity rule
// (event_people). For a moment after a sign-in this can be ahead of the saved
// profile, which only changes on the next rebuild.
const PERSON_EVENTS_SQL = `
  SELECT e.id, e.type, e.payload,
         e.event_time AS "eventTime",
         e.visitor_id AS "visitorId",
         e.source_id  AS "sourceId"
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
    AND COALESCE(p.member_number, e.visitor_id::text) = $1
  ORDER BY e.event_time DESC, e.id DESC
  LIMIT $2`;

const CUSTOMER_ID_PATTERN = /^[A-Za-z0-9._@:+-]{1,128}$/;
const VISITOR_ID_PATTERN = /^[0-9a-f-]{8,36}$/;

type Found = { matchedBy: string; profile: { id: string } & Record<string, unknown> };
type LookupError = { status: 400 | 404; code: string; message: string };

// Works out which identity was given, then finds the profile across employee IDs,
// external app IDs, or visitor UUIDs (whole or first 8+ characters).
async function findProfile(rawId: string): Promise<Found | LookupError> {
  const id = rawId.trim();
  if (!CUSTOMER_ID_PATTERN.test(id)) {
    return { status: 400, code: "INVALID_ID", message: "give an employee/customer ID (like 104233) or a visitor ID (at least 8 characters)" };
  }
  const byCustomer = await pool.query(FIND_BY_MEMBER_SQL, [id]);
  if (byCustomer.rows[0]) return { matchedBy: "customer ID", profile: byCustomer.rows[0] };
  const visitorId = id.toLowerCase();
  if (VISITOR_ID_PATTERN.test(visitorId)) {
    const result = await pool.query(FIND_BY_VISITOR_SQL, [visitorId]);
    if (result.rows[0]) return { matchedBy: "visitor ID", profile: result.rows[0] };
  }
  return { status: 404, code: "PROFILE_NOT_FOUND", message: `no profile for ${id}` };
}

function sendError(reply: FastifyReply, error: LookupError): FastifyReply {
  return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
}

export async function profilesRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { limit?: string; traffic?: string } }>("/api/profiles", async (request, reply) => {
    const test = wantsTest(request.query.traffic);
    if (test === null) return reply.code(400).send({ error: { code: "INVALID_TRAFFIC", message: "traffic must be real or test" } });
    const limit = parseLimit(request.query.limit);
    const result = await pool.query(LIST_PROFILES_SQL, [limit, test]);
    return { profiles: result.rows };
  });

  // matchedBy says which identity found the profile, as Adobe's lookup
  // asks for an identity namespace (here: member number or visitor ID).
  // segments lists every stay in a segment, current ones first (exitedAt null).
  app.get<{ Params: { id: string } }>("/api/profiles/:id", async (request, reply) => {
    const found = await findProfile(request.params.id);
    if ("status" in found) return sendError(reply, found);
    const segments = await pool.query(PERSON_SEGMENTS_SQL, [found.profile.id]);
    return { ...found, segments: segments.rows };
  });

  // Forget a person (privacy deletion request). Deletes their events and
  // everything worked out from them. Adobe: a Privacy Service delete job.
  app.delete<{ Params: { id: string } }>("/api/profiles/:id", async (request, reply) => {
    const found = await findProfile(request.params.id);
    if ("status" in found) return sendError(reply, found);
    const visitorIds = (found.profile.visitorIds as string[] | undefined) ?? [];
    const result = await forgetPerson(found.profile.id, visitorIds, request.log);
    return { forgotten: true, ...result };
  });

  // Adobe: the Events tab of a profile in the profile viewer.
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    "/api/profiles/:id/events",
    async (request, reply) => {
      const found = await findProfile(request.params.id);
      if ("status" in found) return sendError(reply, found);
      const limit = parseLimit(request.query.limit);
      const result = await pool.query(PERSON_EVENTS_SQL, [found.profile.id, limit]);
      return { personId: found.profile.id, events: result.rows };
    },
  );
}
