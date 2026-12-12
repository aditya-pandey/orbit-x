// GET /api/decide picks the offer one visitor or customer should see in one
// placement, enforcing frequency caps (max_impressions_7d) and shift quiet
// hours (quiet_during_shift). GET /api/offers reports impressions & clicks.
// The offer wizard uses GET/POST /api/placements (the spots offers go in),
// GET /api/offers/forecast (who would really see a new offer), POST and
// PUT /api/offers (save), and /api/decide?preview=<id> (see a draft on the site).

import type { FastifyInstance, FastifyReply } from "fastify";
import { currentSpace, currentSpaceOrNull, pool } from "../db.ts";
import { authenticateSource } from "../schemas.ts";
import { parseFilters, reportTimeZone, sendError as sendReportError } from "./reports.ts";
import { PROFILE_IS_TEST } from "../traffic.ts";
import { pseudonym } from "../identity.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CUSTOMER_PATTERN = /^[A-Za-z0-9._@:+-]{1,128}$/;
const PLACEMENT_PATTERN = /^[a-z0-9-]{1,40}$/;

// Shift quiet-hour windows come from each workspace's shiftWindows config.
function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function nowMinutesInZone(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: reportTimeZone(), hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return h * 60 + m;
}

function isInShift(shiftCode: string | undefined): boolean {
  if (!shiftCode) return false;
  const windows = currentSpace().settings.shiftWindows;
  const pair = windows[shiftCode.toUpperCase()] ?? windows[shiftCode];
  if (!pair || pair.length !== 2) return false;
  const start = parseMinutes(pair[0]);
  const end = parseMinutes(pair[1]);
  const m = nowMinutesInZone();
  return start < end ? m >= start && m < end : m >= start || m < end;
}

function sendError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}

type PersonCtx = { person_id: string; visitor_ids: string[]; attributes: Record<string, string> | null };

async function resolvePerson(visitorId: string | null, customerId: string | null): Promise<PersonCtx | null> {
  if (customerId) {
    const res = await pool.query<PersonCtx>("SELECT person_id, visitor_ids, attributes FROM profiles WHERE person_id = $1 LIMIT 1", [customerId]);
    return res.rows[0] ?? { person_id: customerId, visitor_ids: [], attributes: {} };
  }
  if (visitorId) {
    const res = await pool.query<PersonCtx>("SELECT person_id, visitor_ids, attributes FROM profiles WHERE $1 = ANY (visitor_ids) LIMIT 1", [visitorId]);
    return res.rows[0] ?? null;
  }
  return null;
}

const CAP_FILTER_SQL = `
  (o.max_impressions_7d IS NULL
   OR $3::text IS NULL
   OR (SELECT count(*) FROM analytics_events ev
        WHERE ev.person_id = $3
          AND ev.type IN ('offer.shown', 'offer.displayed', 'nudge.displayed')
          AND COALESCE(ev.payload->>'offerId', ev.payload->>'nudgeId') = o.id::text
          AND ev.event_time >= now() - interval '7 days') < o.max_impressions_7d)`;

const JOURNEY_OFFER_SQL = `
  SELECT o.id, o.name, o.headline, o.body,
         o.cta_label AS "ctaLabel", o.cta_target AS "ctaTarget",
         o.quiet_during_shift AS "quietDuringShift",
         j.name AS "journeyName"
  FROM journey_offers jo
  JOIN offers o ON o.id = jo.offer_id AND o.active AND o.placement = $2
  JOIN journey_runs r ON r.id = jo.run_id
  JOIN journeys j ON j.id = r.journey_id
  WHERE now() >= jo.starts_at AND now() < jo.ends_at
    AND (jo.person_id = $3 OR jo.person_id = ANY ($1::text[]))
    AND ${CAP_FILTER_SQL}
  ORDER BY jo.starts_at DESC
  LIMIT 1`;

const DECIDE_SQL = `
  SELECT o.id, o.name, o.headline, o.body,
         o.cta_label AS "ctaLabel", o.cta_target AS "ctaTarget",
         o.quiet_during_shift AS "quietDuringShift",
         s.name AS "segmentName"
  FROM offers o
  LEFT JOIN segments s ON s.id = o.segment_id
  WHERE o.active AND o.placement = $2
    AND (o.segment_id IS NULL
         OR EXISTS (
               SELECT 1 FROM segment_members m
                WHERE m.segment_id = o.segment_id AND m.exited_at IS NULL
                  AND (m.person_id = $3 OR m.person_id = ANY ($1::text[]))))
    AND ${CAP_FILTER_SQL}
  ORDER BY o.priority DESC, o.name
  LIMIT 1`;

const OFFER_STATS_SQL = `
  WITH ev AS (
    SELECT * FROM analytics_events
    WHERE is_test = $2 AND NOT is_repeat
      AND type IN ('offer.shown', 'offer.displayed', 'offer.clicked', 'nudge.displayed', 'nudge.clicked')
      AND event_time >= ($3::timestamp AT TIME ZONE $1)
      AND event_time <  ($4::timestamp AT TIME ZONE $1)
  )
  SELECT o.id, o.name, o.placement, o.priority, o.active, o.headline, o.body,
         o.cta_label AS "ctaLabel", o.cta_target AS "ctaTarget",
         o.segment_id AS "segmentId", o.created_at AS "createdAt",
         o.max_impressions_7d AS "maxImpressions7d",
         o.quiet_during_shift AS "quietDuringShift",
         s.name AS "segmentName",
         (count(ev.id) FILTER (WHERE ev.type IN ('offer.shown', 'offer.displayed', 'nudge.displayed')))::int AS impressions,
         (count(ev.id) FILTER (WHERE ev.type IN ('offer.clicked', 'nudge.clicked')))::int     AS clicks,
         (count(DISTINCT ev.person_id) FILTER (WHERE ev.type IN ('offer.shown', 'offer.displayed', 'nudge.displayed')))::int AS "peopleReached"
  FROM offers o
  LEFT JOIN segments s ON s.id = o.segment_id
  LEFT JOIN ev ON COALESCE(ev.payload->>'offerId', ev.payload->>'nudgeId') = o.id::text
  GROUP BY o.id, s.name
  ORDER BY o.placement, o.priority DESC, o.name`;

type DecideQuery = { visitorId?: string; customerId?: string; placement?: string; preview?: string; k?: string };
type OfferRow = { segmentName?: string | null; journeyName?: string; quietDuringShift?: boolean } & Record<string, unknown>;
type StatsRow = { impressions: number; clicks: number } & Record<string, unknown>;

type OfferBody = {
  name: string;
  active?: boolean;
  placement: string;
  segmentId?: string | null;
  priority: number;
  headline: string;
  body: string;
  ctaLabel: string;
  ctaTarget: string;
  maxImpressions7d?: number | null;
  quietDuringShift?: boolean;
};

// One shape for creating and editing an offer. Links stay on the site
// ("/basket.html", "#newsletter"), matching the offers_cta_target_check rule.
const offerBodySchema = {
  type: "object",
  required: ["name", "placement", "priority", "headline", "body", "ctaLabel", "ctaTarget"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    active: { type: "boolean" },
    placement: { type: "string", pattern: "^[a-z0-9-]{1,40}$" },
    segmentId: { type: ["string", "null"], pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" },
    priority: { type: "integer", minimum: 0, maximum: 1000 },
    headline: { type: "string", minLength: 1, maxLength: 120 },
    body: { type: "string", minLength: 1, maxLength: 300 },
    ctaLabel: { type: "string", minLength: 1, maxLength: 60 },
    ctaTarget: { type: "string", pattern: "^(#[a-z0-9-]+|/[a-zA-Z0-9/_.?=&-]+)$" },
    maxImpressions7d: { type: ["integer", "null"], minimum: 1, maximum: 100 },
    quietDuringShift: { type: "boolean" },
  },
} as const;

const placementBodySchema = {
  type: "object",
  required: ["key", "name"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: "^[a-z0-9-]{1,40}$" },
    name: { type: "string", minLength: 1, maxLength: 80 },
    description: { type: "string", maxLength: 300 },
    pageUrl: { type: ["string", "null"], pattern: "^https?://\\S+$", maxLength: 300 },
  },
} as const;

type PlacementBody = { key: string; name: string; description?: string; pageUrl?: string | null };

// Spots with how busy they are: offers in each, whether anything is shown to
// everyone (a fallback), and impressions in the last 30 days of real traffic.
const PLACEMENTS_SQL = `
  SELECT p.key, p.name, p.description, p.page_url AS "pageUrl",
         (SELECT count(*) FROM offers o WHERE o.placement = p.key)::int AS offers,
         (SELECT count(*) FROM offers o WHERE o.placement = p.key AND o.active)::int AS "activeOffers",
         EXISTS (SELECT 1 FROM offers o WHERE o.placement = p.key AND o.active AND o.segment_id IS NULL) AS "hasFallback",
         (SELECT count(*) FROM analytics_events ev
           WHERE ev.type IN ('offer.displayed', 'nudge.displayed') AND NOT ev.is_test AND ev.payload->>'placement' = p.key
             AND ev.event_time >= now() - interval '30 days')::int AS "impressions30d"
  FROM placements p
  ORDER BY p.name`;

// Reach forecast (Adobe: decision simulation). For everyone in the chosen
// audience (or every real profile when it's for everyone), find the
// higher-ranked live offer in the same spot that would win instead. Ranking
// is Decide's own: priority, then name. Journey offers and caps are left
// out; they can only lower the number.
const FORECAST_SQL = `
  WITH audience AS (
    SELECT m.person_id FROM segment_members m
     WHERE $2::uuid IS NOT NULL AND m.segment_id = $2 AND m.exited_at IS NULL AND NOT m.is_test
    UNION
    SELECT pr.person_id FROM profiles pr
     WHERE $2::uuid IS NULL AND NOT ${PROFILE_IS_TEST}
  ),
  rivals AS (
    SELECT o.id, o.name, o.priority, o.segment_id FROM offers o
     WHERE o.active AND o.placement = $1
       AND ($4::uuid IS NULL OR o.id <> $4)
       AND (o.priority > $3 OR (o.priority = $3 AND o.name < $5))
  ),
  beaten AS (
    SELECT DISTINCT ON (a.person_id) a.person_id, r.name, r.priority
    FROM audience a
    JOIN rivals r ON r.segment_id IS NULL OR EXISTS (
      SELECT 1 FROM segment_members m
       WHERE m.segment_id = r.segment_id AND m.person_id = a.person_id AND m.exited_at IS NULL)
    ORDER BY a.person_id, r.priority DESC, r.name
  )
  SELECT (SELECT count(*) FROM audience)::int AS audience,
         COALESCE((SELECT json_agg(json_build_object('name', b.name, 'priority', b.priority, 'people', b.people)
                               ORDER BY b.priority DESC, b.name)
                     FROM (SELECT name, priority, count(*)::int AS people FROM beaten GROUP BY name, priority) b), '[]') AS "lostTo"`;

// Postgres error codes turned into our error shape.
function offerSaveError(reply: FastifyReply, error: unknown): FastifyReply {
  const code = (error as { code?: string }).code;
  if (code === "23505") return sendError(reply, 409, "OFFER_NAME_TAKEN", "another offer already has that name");
  if (code === "23503") return sendError(reply, 400, "UNKNOWN_AUDIENCE", "that audience doesn't exist");
  if (code === "23514") return sendError(reply, 400, "INVALID_OFFER", "the link must be a page on the site (/...) or a part of the page (#...)");
  throw error;
}

const ensurePlacement = (key: string) =>
  pool.query(`INSERT INTO placements (key, name) VALUES ($1, initcap(replace($1, '-', ' '))) ON CONFLICT (key) DO NOTHING`, [key]);

function offerValues(b: OfferBody): unknown[] {
  return [b.name, b.placement, b.segmentId ?? null, b.priority, b.headline, b.body, b.ctaLabel, b.ctaTarget,
    b.maxImpressions7d ?? null, b.quietDuringShift ?? false, b.active ?? true];
}

export async function offersRoutes(app: FastifyInstance): Promise<void> {
  // Deterministic 50/50 A/B experiment bucketing for any customerId + experiment key.
  app.get<{ Querystring: { customerId?: string; key?: string } }>("/api/experiment", async (request, reply) => {
    if (!currentSpaceOrNull()) return sendError(reply, 401, "INVALID_SOURCE_KEY", "experiment lookup requires a server-kind X-Orbit-Key");
    const rawKey = typeof request.headers["x-orbit-key"] === "string" ? request.headers["x-orbit-key"] : undefined;
    const source = authenticateSource(rawKey);
    if (!source || source.kind !== "server") {
      return sendError(reply, 401, "INVALID_SOURCE_KEY", "experiment lookup requires a server-kind X-Orbit-Key");
    }
    const customerId = request.query.customerId?.trim();
    const key = request.query.key?.trim();
    if (!customerId || !CUSTOMER_PATTERN.test(customerId)) {
      return sendError(reply, 400, "INVALID_CUSTOMER_ID", "customerId is required");
    }
    if (!key || !PLACEMENT_PATTERN.test(key)) {
      return sendError(reply, 400, "INVALID_KEY", "key must be lowercase letters, digits and dashes");
    }
    let h = 2166136261;
    const input = `${key}:${pseudonym(customerId)}`;
    for (let i = 0; i < input.length; i++) h = Math.imul(h ^ input.charCodeAt(i), 16777619);
    const bucket = (h >>> 0) % 100;
    const variant = bucket < 50 ? "control" : "treatment";
    return { key, customerId, variant, bucket };
  });

  app.get<{ Querystring: DecideQuery }>("/api/decide", async (request, reply) => {
    // The write key (?k= or X-Orbit-Key) picks the workspace; see space-routing.ts.
    if (!currentSpaceOrNull()) return sendError(reply, 401, "INVALID_SOURCE_KEY", "add the site's write key: ?k=<key>");
    const rawVisitor = request.query.visitorId ? String(request.query.visitorId).toLowerCase() : null;
    const rawCustomer = request.query.customerId ? String(request.query.customerId).trim() : null;
    const placement = String(request.query.placement ?? "");

    if (!PLACEMENT_PATTERN.test(placement)) {
      return sendError(reply, 400, "INVALID_PLACEMENT", "placement must be lowercase letters, digits and dashes");
    }

    // Preview: show one nudge (even a draft) in its own spot, for whoever
    // opened the page with #orbit-preview=<nudge id>. Nobody is looked up,
    // nothing is counted; orbit.js doesn't record it as shown.
    if (request.query.preview !== undefined) {
      const previewId = String(request.query.preview).toLowerCase();
      if (!UUID_PATTERN.test(previewId)) return sendError(reply, 400, "INVALID_OFFER_ID", "preview must be a nudge id");
      const found = await pool.query(
        `SELECT id, name, headline, body, cta_label AS "ctaLabel", cta_target AS "ctaTarget"
         FROM offers WHERE id = $1 AND placement = $2`,
        [previewId, placement],
      );
      const offer = found.rows[0] ?? null;
      return { placement, offer, preview: true, reason: offer ? "Preview" : "This nudge isn't for this spot" };
    }

    if (rawCustomer) {
      const rawKey = typeof request.headers["x-orbit-key"] === "string" ? request.headers["x-orbit-key"] : undefined;
      const source = authenticateSource(rawKey);
      if (!source || source.kind !== "server") {
        return sendError(reply, 401, "INVALID_SOURCE_KEY", "customerId lookup requires a server-kind X-Orbit-Key");
      }
      if (!CUSTOMER_PATTERN.test(rawCustomer)) {
        return sendError(reply, 400, "INVALID_CUSTOMER_ID", "customerId is invalid");
      }
    } else if (!rawVisitor || !UUID_PATTERN.test(rawVisitor)) {
      return sendError(reply, 400, "INVALID_VISITOR_ID", "visitorId must be a UUID");
    }

    const person = await resolvePerson(rawVisitor, rawCustomer && pseudonym(rawCustomer));
    const personId = person?.person_id ?? null;
    const allIds = Array.from(new Set([...(person?.visitor_ids ?? []), ...(rawVisitor ? [rawVisitor] : []), ...(personId ? [personId] : [])]));
    const inActiveShift = isInShift(person?.attributes?.shiftCode);

    const fromJourney = await pool.query<OfferRow>(JOURNEY_OFFER_SQL, [allIds, placement, personId]);
    const journeyRow = fromJourney.rows[0];
    if (journeyRow) {
      if (journeyRow.quietDuringShift && inActiveShift) {
        return { placement, offer: null, reason: "Suppressed during active shift" };
      }
      const { journeyName, quietDuringShift: _q, ...offer } = journeyRow;
      return { placement, offer, reason: `Sent by the "${journeyName}" journey` };
    }

    const result = await pool.query<OfferRow>(DECIDE_SQL, [allIds, placement, personId]);
    const row = result.rows[0];
    if (!row) return { placement, offer: null, reason: "No offer for this placement" };
    if (row.quietDuringShift && inActiveShift) {
      return { placement, offer: null, reason: "Suppressed during active shift" };
    }
    const { segmentName, quietDuringShift: _q, ...offer } = row;
    const reason = segmentName ? `Because you're in "${segmentName}"` : "Shown to everyone";
    return { placement, offer, reason };
  });

  app.get<{ Querystring: { from?: string; to?: string; traffic?: string } }>("/api/offers", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendReportError(reply, filters);
    const result = await pool.query<StatsRow>(OFFER_STATS_SQL, [
      reportTimeZone(),
      filters.test,
      filters.from,
      filters.toExclusive,
    ]);
    const offers = result.rows.map((row) => ({
      ...row,
      clickThroughRate: row.impressions === 0 ? null : Math.round((row.clicks / row.impressions) * 1000) / 10,
    }));
    return { from: filters.from, to: filters.to, traffic: filters.test ? "test" : "real", offers };
  });

  // Saves an offer by name: a new name creates it, an existing name updates
  // it (config packs and the smoke test rely on that). The wizard checks the
  // name first and uses PUT /api/offers/:id to edit.
  app.post<{ Body: OfferBody }>("/api/offers", { schema: { body: offerBodySchema } }, async (request, reply) => {
    const b = request.body;
    try {
      await ensurePlacement(b.placement);
      const res = await pool.query<{ id: string }>(
        `INSERT INTO offers (name, placement, segment_id, priority, headline, body, cta_label, cta_target, max_impressions_7d, quiet_during_shift, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (name) DO UPDATE SET
           placement = EXCLUDED.placement,
           segment_id = EXCLUDED.segment_id,
           priority = EXCLUDED.priority,
           headline = EXCLUDED.headline,
           body = EXCLUDED.body,
           cta_label = EXCLUDED.cta_label,
           cta_target = EXCLUDED.cta_target,
           max_impressions_7d = EXCLUDED.max_impressions_7d,
           quiet_during_shift = EXCLUDED.quiet_during_shift,
           active = EXCLUDED.active
         RETURNING id`,
        offerValues(b),
      );
      return reply.code(201).send({ id: res.rows[0]!.id, name: b.name, offer: { id: res.rows[0]!.id, name: b.name } });
    } catch (error) {
      return offerSaveError(reply, error);
    }
  });

  // Edits one offer in place (the wizard's "Save changes").
  app.put<{ Params: { id: string }; Body: OfferBody }>("/api/offers/:id", { schema: { body: offerBodySchema } }, async (request, reply) => {
    if (!UUID_PATTERN.test(request.params.id)) return sendError(reply, 400, "INVALID_OFFER_ID", "offer id must be a UUID");
    try {
      await ensurePlacement(request.body.placement);
      const res = await pool.query<{ id: string }>(
        `UPDATE offers SET name = $1, placement = $2, segment_id = $3, priority = $4, headline = $5, body = $6,
           cta_label = $7, cta_target = $8, max_impressions_7d = $9, quiet_during_shift = $10, active = $11
         WHERE id = $12 RETURNING id`,
        [...offerValues(request.body), request.params.id],
      );
      if (!res.rows[0]) return sendError(reply, 404, "OFFER_NOT_FOUND", "offer not found");
      return { offer: { id: res.rows[0].id, name: request.body.name } };
    } catch (error) {
      return offerSaveError(reply, error);
    }
  });

  // Deletes an offer that isn't live and no journey uses. Its past shown and
  // clicked events stay in the event log (append-only); reports just stop
  // listing it by name.
  app.delete<{ Params: { id: string } }>("/api/offers/:id", async (request, reply) => {
    if (!UUID_PATTERN.test(request.params.id)) return sendError(reply, 400, "INVALID_OFFER_ID", "offer id must be a UUID");
    const found = await pool.query<{ active: boolean; in_journey: boolean }>(
      `SELECT o.active,
              EXISTS (SELECT 1 FROM journeys j WHERE j.steps @> jsonb_build_array(jsonb_build_object('offerId', o.id::text))) AS in_journey
       FROM offers o WHERE o.id = $1`,
      [request.params.id],
    );
    const offer = found.rows[0];
    if (!offer) return sendError(reply, 404, "OFFER_NOT_FOUND", "offer not found");
    if (offer.active) return sendError(reply, 409, "OFFER_LIVE", "pause the offer before deleting it");
    if (offer.in_journey) return sendError(reply, 409, "OFFER_IN_JOURNEY", "a journey shows this offer; change the journey first");
    await pool.query("DELETE FROM offers WHERE id = $1", [request.params.id]);
    return reply.code(204).send();
  });

  // Deletes a spot that no offer uses.
  app.delete<{ Params: { key: string } }>("/api/placements/:key", async (request, reply) => {
    const key = request.params.key;
    if (!PLACEMENT_PATTERN.test(key)) return sendError(reply, 400, "INVALID_PLACEMENT", "placement must be lowercase letters, digits and dashes");
    const used = await pool.query("SELECT 1 FROM offers WHERE placement = $1 LIMIT 1", [key]);
    if (used.rows[0]) return sendError(reply, 409, "PLACEMENT_IN_USE", "offers still use this spot; delete or move them first");
    const res = await pool.query("DELETE FROM placements WHERE key = $1", [key]);
    if (res.rowCount === 0) return sendError(reply, 404, "PLACEMENT_NOT_FOUND", "spot not found");
    return reply.code(204).send();
  });

  app.get("/api/placements", async () => ({ placements: (await pool.query(PLACEMENTS_SQL)).rows }));

  app.post<{ Body: PlacementBody }>("/api/placements", { schema: { body: placementBodySchema } }, async (request, reply) => {
    const b = request.body;
    const res = await pool.query(
      `INSERT INTO placements (key, name, description, page_url) VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING RETURNING key, name, description, page_url AS "pageUrl"`,
      [b.key, b.name, b.description ?? "", b.pageUrl ?? null],
    );
    if (!res.rows[0]) return sendError(reply, 409, "PLACEMENT_TAKEN", "a spot with that key already exists");
    return reply.code(201).send({ placement: res.rows[0] });
  });

  app.get<{ Querystring: { placement?: string; segmentId?: string; priority?: string; name?: string; excludeOfferId?: string } }>(
    "/api/offers/forecast",
    async (request, reply) => {
      const q = request.query;
      const placement = String(q.placement ?? "");
      const segmentId = q.segmentId ? String(q.segmentId) : null;
      const exclude = q.excludeOfferId ? String(q.excludeOfferId) : null;
      const priority = Number(q.priority ?? 0);
      if (!PLACEMENT_PATTERN.test(placement)) return sendError(reply, 400, "INVALID_PLACEMENT", "placement must be lowercase letters, digits and dashes");
      if (segmentId && !UUID_PATTERN.test(segmentId)) return sendError(reply, 400, "INVALID_SEGMENT_ID", "segmentId must be a UUID");
      if (exclude && !UUID_PATTERN.test(exclude)) return sendError(reply, 400, "INVALID_OFFER_ID", "excludeOfferId must be a UUID");
      if (!Number.isInteger(priority) || priority < 0 || priority > 1000) return sendError(reply, 400, "INVALID_PRIORITY", "priority must be a whole number from 0 to 1000");
      const res = await pool.query<{ audience: number; lostTo: { name: string; priority: number; people: number }[] }>(
        FORECAST_SQL,
        [placement, segmentId, priority, exclude, String(q.name ?? "")],
      );
      const { audience, lostTo } = res.rows[0]!;
      const beaten = lostTo.reduce((sum, r) => sum + r.people, 0);
      return { placement, audience, wouldSee: audience - beaten, lostTo };
    },
  );

  app.patch<{ Params: { id: string }; Body: { active?: boolean } }>("/api/offers/:id", async (request, reply) => {
    if (!UUID_PATTERN.test(request.params.id)) return sendError(reply, 400, "INVALID_OFFER_ID", "offer id must be a UUID");
    const active = typeof request.body?.active === "boolean" ? request.body.active : undefined;
    if (active === undefined) return sendError(reply, 400, "INVALID_OFFER", "body must include boolean active");
    const res = await pool.query<{ id: string; active: boolean }>(
      "UPDATE offers SET active = $2 WHERE id = $1 RETURNING id, active",
      [request.params.id, active],
    );
    if (!res.rows[0]) return sendError(reply, 404, "OFFER_NOT_FOUND", "offer not found");
    return { offer: res.rows[0] };
  });
}
