// The analysis tools: revenue, acquisition (channels and campaigns), a funnel
// builder, retention cohorts, and pages and paths. Every report reads the
// same data view as the others (analytics_events through FILTERED_EVENTS), so
// it honours the date range, real/test traffic and the audience filter.
// Adobe equivalents: revenue and AOV metrics, marketing channels with first-
// and last-touch attribution, Fallout, Cohort table, and Flow.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { listSchemas } from "../schemas.ts";
import { FILTERED_EVENTS, baseParams, describe, parseFilters, primaryConversionEvent, sendError, type Filters } from "./reports.ts";

type Query = Record<string, string | undefined>;

const MAX_FUNNEL_STEPS = 6;
const DAY_MS = 86_400_000;

// Event types whose payload has a number called "value" (orders, payments,
// donations...). Revenue can only be counted from these.
function valueEvents(): { type: string; label: string }[] {
  return listSchemas()
    .filter((s) => {
      const props = (s.payloadSchema as { properties?: Record<string, { type?: string }> }).properties;
      return props?.value?.type === "number";
    })
    .map((s) => ({ type: s.type, label: s.labelPlural }));
}

function knownTypes(): Set<string> {
  return new Set(listSchemas().map((s) => s.type));
}

// The workspace's main conversion if it carries a value, else something that
// looks like an order, else the first value event.
function defaultValueEvent(events: { type: string }[]): string | null {
  return events.find((e) => e.type === primaryConversionEvent())?.type
    ?? events.find((e) => /order|purchase|payment/.test(e.type))?.type
    ?? events[0]?.type
    ?? null;
}

// The same length of time just before the chosen range, for "vs previous".
function previousPeriod(filters: Filters): Filters {
  const days = filters.days;
  const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
  return { ...filters, from: shift(filters.from, -days), to: shift(filters.from, -1), toExclusive: filters.from };
}

// ---------- Revenue ----------

const SALES = `sales AS (SELECT * FROM ev WHERE type = $7 AND jsonb_typeof(payload->'value') = 'number')`;

const REVENUE_TREND_SQL = `
  WITH ev AS (${FILTERED_EVENTS}), ${SALES},
  buckets AS (SELECT generate_series($3::timestamp, $4::timestamp - interval '1 day', interval '1 day') AS bucket)
  SELECT to_char(b.bucket, 'YYYY-MM-DD"T"HH24:MI') AS bucket,
         COALESCE(sum((s.payload->>'value')::numeric), 0)::float8 AS revenue,
         count(s.id)::int AS orders,
         count(DISTINCT s.person_id)::int AS buyers
  FROM buckets b
  LEFT JOIN sales s ON date_trunc('day', s.event_time AT TIME ZONE $1) = b.bucket
  GROUP BY b.bucket
  ORDER BY b.bucket`;

const REVENUE_TOTALS_SQL = `
  WITH ev AS (${FILTERED_EVENTS}), ${SALES}
  SELECT COALESCE(sum((payload->>'value')::numeric), 0)::float8 AS revenue,
         count(*)::int AS orders,
         count(DISTINCT person_id)::int AS buyers,
         (SELECT count(*) FROM (SELECT person_id FROM sales GROUP BY person_id HAVING count(*) > 1) r)::int AS "repeatBuyers",
         (SELECT count(DISTINCT visitor_id) FROM ev)::int AS visitors,
         (SELECT count(DISTINCT person_id) FROM ev)::int AS people,
         (SELECT payload->>'currency' FROM sales WHERE payload ? 'currency'
           GROUP BY 1 ORDER BY count(*) DESC LIMIT 1) AS currency
  FROM sales`;

type RevenueTotals = { revenue: number; orders: number; buyers: number; repeatBuyers: number; visitors: number; people: number; currency: string | null };

function withRatios(t: RevenueTotals) {
  return {
    ...t,
    averageOrderValue: t.orders === 0 ? null : Math.round((t.revenue / t.orders) * 100) / 100,
    revenuePerVisitor: t.visitors === 0 ? null : Math.round((t.revenue / t.visitors) * 100) / 100,
    buyerRate: t.people === 0 ? null : Math.round((t.buyers / t.people) * 1000) / 10,
  };
}

// ---------- Acquisition ----------

// Each person's campaign: their first (or last) visit that carried campaign
// tags in the range; people with none are "Direct". Tagged visits win over
// untagged ones, like a marketing channel that "doesn't override".
// Visits are counted across every browser stitched to the person.
const CHANNEL_SQL = `
  CASE WHEN src IS NULL THEN 'Direct'
       WHEN med IN ('cpc', 'ppc', 'paid', 'paid-search', 'paidsearch') THEN 'Paid search'
       WHEN med IN ('social', 'paid-social', 'social-paid') THEN 'Social'
       WHEN med IN ('email', 'newsletter') THEN 'Email'
       WHEN med = 'referral' THEN 'Referral'
       WHEN med IN ('display', 'banner') THEN 'Display'
       ELSE 'Other campaigns' END`;

const ACQUISITION_BY: Record<string, { label: string; sql: string }> = {
  channel: { label: "Channel", sql: CHANNEL_SQL },
  source: { label: "Source", sql: "COALESCE(src, '(direct)')" },
  medium: { label: "Medium", sql: "COALESCE(med, '(none)')" },
  campaign: { label: "Campaign", sql: "COALESCE(camp, '(none)')" },
};

function acquisitionSql(bySql: string): string {
  return `
    WITH ev AS (${FILTERED_EVENTS}),
    touches AS (
      SELECT person_id, event_time,
             payload->>'utmSource' AS src, payload->>'utmMedium' AS med, payload->>'utmCampaign' AS camp
      FROM ev WHERE type IN ('page.viewed', 'screen.viewed') AND payload ? 'utmSource'
    ),
    people AS (SELECT DISTINCT person_id FROM ev),
    pick AS (
      SELECT DISTINCT ON (p.person_id) p.person_id, t.src, t.med, t.camp
      FROM people p
      LEFT JOIN touches t ON t.person_id = p.person_id
      ORDER BY p.person_id,
               CASE WHEN $8 = 'first' THEN t.event_time END ASC NULLS LAST,
               CASE WHEN $8 = 'last' THEN t.event_time END DESC NULLS LAST
    ),
    conv AS (
      SELECT person_id, count(*) AS n,
             sum(CASE WHEN jsonb_typeof(payload->'value') = 'number' THEN (payload->>'value')::numeric ELSE 0 END) AS v
      FROM ev WHERE type = $7 GROUP BY person_id
    )
    SELECT ${bySql} AS value,
           count(*)::int AS people,
           count(c.person_id)::int AS converters,
           COALESCE(sum(c.n), 0)::int AS conversions,
           COALESCE(sum(c.v), 0)::float8 AS revenue
    FROM pick LEFT JOIN conv c USING (person_id)
    GROUP BY 1
    ORDER BY people DESC, value`;
}

// ---------- Funnel builder ----------

// One CTE per step: the first time each person did step n after step n-1.
// The steps are parameters ($7 is a text array), never pasted into the SQL.
function funnelSql(count: number): string {
  const ctes = [`s1 AS (SELECT person_id, min(event_time) AS at FROM ev WHERE type = ($7::text[])[1] GROUP BY person_id)`];
  for (let i = 2; i <= count; i++) {
    ctes.push(`s${i} AS (
      SELECT p.person_id, min(e.event_time) AS at
      FROM s${i - 1} p JOIN ev e ON e.person_id = p.person_id AND e.type = ($7::text[])[${i}] AND e.event_time >= p.at
      GROUP BY p.person_id)`);
  }
  const columns = [`json_build_object('people', (SELECT count(*) FROM s1))`];
  for (let i = 2; i <= count; i++) {
    columns.push(`json_build_object(
      'people', (SELECT count(*) FROM s${i}),
      'medianMinutes', (SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM b.at - a.at)) / 60)::numeric, 1)
                          FROM s${i} b JOIN s${i - 1} a USING (person_id)))`);
  }
  return `WITH ev AS (${FILTERED_EVENTS}), ${ctes.join(",\n")} SELECT json_build_array(${columns.join(", ")}) AS steps`;
}

// ---------- Retention ----------

const RETENTION_SQL = `
  WITH ev AS (${FILTERED_EVENTS}),
  firsts AS (
    SELECT a.person_id, min(a.event_time) AS first_at
    FROM analytics_events a
    WHERE a.is_test = $2 AND NOT a.is_repeat AND a.person_id IN (SELECT person_id FROM ev)
    GROUP BY a.person_id
  ),
  cohort AS (
    SELECT person_id, date_trunc('week', first_at AT TIME ZONE $1)::date AS week
    FROM firsts WHERE first_at >= ($3::timestamp AT TIME ZONE $1)
  ),
  activity AS (
    SELECT DISTINCT c.person_id, c.week,
           ((date_trunc('week', e.event_time AT TIME ZONE $1)::date - c.week) / 7)::int AS wk
    FROM cohort c JOIN ev e ON e.person_id = c.person_id
    WHERE $7::text IS NULL OR e.type = $7
  )
  SELECT to_char(c.week, 'YYYY-MM-DD') AS week,
         count(*)::int AS size,
         COALESCE((SELECT json_agg(json_build_object('week', x.wk, 'people', x.n) ORDER BY x.wk)
                     FROM (SELECT a.wk, count(*)::int AS n FROM activity a WHERE a.week = c.week GROUP BY a.wk) x), '[]') AS returns
  FROM cohort c
  GROUP BY c.week
  ORDER BY c.week`;

// ---------- Screens, Pages and Paths ----------

// Supports both app screens (screen.viewed) and web pages (page.viewed).
const VISITS = `
  pv AS (
    SELECT id,
           COALESCE(visitor_id::text, person_id) AS session_key,
           person_id,
           event_time,
           CASE
             WHEN type = 'screen.viewed' THEN COALESCE(NULLIF(split_part(split_part(payload->>'screen', '?', 1), '#', 1), ''), '/')
             ELSE COALESCE(NULLIF(split_part(split_part(regexp_replace(payload->>'url', '^[a-zA-Z]+://[^/]+', ''), '?', 1), '#', 1), ''), '/')
           END AS page
    FROM ev WHERE type IN ('screen.viewed', 'page.viewed')
  ),
  marked AS (
    SELECT *, CASE WHEN lag(event_time) OVER w IS NULL OR event_time - lag(event_time) OVER w > interval '30 minutes' THEN 1 ELSE 0 END AS starts
    FROM pv WINDOW w AS (PARTITION BY session_key ORDER BY event_time)
  ),
  sess AS (
    SELECT *, sum(starts) OVER (PARTITION BY session_key ORDER BY event_time ROWS UNBOUNDED PRECEDING) AS visit FROM marked
  ),
  ordered AS (
    SELECT *, row_number() OVER v AS n, count(*) OVER (PARTITION BY session_key, visit) AS len,
           lead(page) OVER v AS next_page, lag(page) OVER v AS prev_page
    FROM sess WINDOW v AS (PARTITION BY session_key, visit ORDER BY event_time)
  )`;

const PAGES_SQL = `
  WITH ev AS (${FILTERED_EVENTS}), ${VISITS}
  SELECT page, count(*)::int AS views, count(DISTINCT person_id)::int AS people,
         (count(*) FILTER (WHERE n = 1))::int AS entries,
         (count(*) FILTER (WHERE next_page IS NULL))::int AS exits,
         (count(*) FILTER (WHERE len = 1))::int AS bounces
  FROM ordered GROUP BY page ORDER BY views DESC, page LIMIT 25`;

const VISIT_TOTALS_SQL = `
  WITH ev AS (${FILTERED_EVENTS}), ${VISITS}
  SELECT (count(*) FILTER (WHERE n = 1))::int AS visits,
         count(*)::int AS views,
         (count(*) FILTER (WHERE n = 1 AND len = 1))::int AS bounces
  FROM ordered`;

const FLOW_SQL = `
  WITH ev AS (${FILTERED_EVENTS}), ${VISITS}
  SELECT 'from' AS side, COALESCE(prev_page, '(session start)') AS page, count(*)::int AS views
    FROM ordered WHERE page = $7 GROUP BY 2
  UNION ALL
  SELECT 'to', COALESCE(next_page, '(session exit)'), count(*)::int
    FROM ordered WHERE page = $7 GROUP BY 2
  ORDER BY side, views DESC, page`;

export async function analysisRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Query }>("/api/reports/revenue", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const events = valueEvents();
    const event = request.query.event ?? defaultValueEvent(events);
    if (event === null) {
      return { ...describe(filters), event: null, availableEvents: [], rows: [], totals: null, previous: null };
    }
    if (!events.some((e) => e.type === event)) {
      return sendError(reply, { status: 400, code: "INVALID_EVENT", message: "event must be an event type with a number called value" });
    }
    const params = [...baseParams(filters), event];
    const [rows, totals, previous] = await Promise.all([
      pool.query(REVENUE_TREND_SQL, params),
      pool.query<RevenueTotals>(REVENUE_TOTALS_SQL, params),
      pool.query<RevenueTotals>(REVENUE_TOTALS_SQL, [...baseParams(previousPeriod(filters)), event]),
    ]);
    const prev = previousPeriod(filters);
    return {
      ...describe(filters),
      granularity: "day",
      event,
      availableEvents: events,
      rows: rows.rows,
      totals: withRatios(totals.rows[0]!),
      previous: { from: prev.from, to: prev.to, ...withRatios(previous.rows[0]!) },
    };
  });

  app.get<{ Querystring: Query }>("/api/reports/acquisition", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const by = ACQUISITION_BY[request.query.by ?? "channel"];
    if (!by) return sendError(reply, { status: 400, code: "INVALID_DIMENSION", message: "by must be channel, source, medium or campaign" });
    const model = request.query.model ?? "first";
    if (model !== "first" && model !== "last") return sendError(reply, { status: 400, code: "INVALID_MODEL", message: "model must be first or last" });
    const event = request.query.event ?? defaultValueEvent(valueEvents()) ?? primaryConversionEvent();
    if (!knownTypes().has(event)) return sendError(reply, { status: 400, code: "INVALID_EVENT", message: "event must be a known event type" });
    const rows = await pool.query(acquisitionSql(by.sql), [...baseParams(filters), event, model]);
    return { ...describe(filters), by: request.query.by ?? "channel", byLabel: by.label, model, event, rows: rows.rows };
  });

  app.get<{ Querystring: Query }>("/api/reports/funnel-builder", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const steps = String(request.query.steps ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (steps.length < 2 || steps.length > MAX_FUNNEL_STEPS) {
      return sendError(reply, { status: 400, code: "INVALID_STEPS", message: `a funnel needs 2 to ${MAX_FUNNEL_STEPS} steps` });
    }
    const types = knownTypes();
    const unknown = steps.find((s) => !types.has(s));
    if (unknown) return sendError(reply, { status: 400, code: "INVALID_STEPS", message: `"${unknown}" isn't a known event type` });
    const labels = new Map(listSchemas().map((s) => [s.type, s.labelPlural]));
    const result = await pool.query<{ steps: { people: number; medianMinutes?: number | null }[] }>(funnelSql(steps.length), [...baseParams(filters), steps]);
    return {
      ...describe(filters),
      steps: result.rows[0]!.steps.map((s, i) => ({ type: steps[i], label: labels.get(steps[i]!) ?? steps[i], ...s })),
    };
  });

  app.get<{ Querystring: Query }>("/api/reports/retention", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const event = request.query.event || null;
    if (event && !knownTypes().has(event)) return sendError(reply, { status: 400, code: "INVALID_EVENT", message: "event must be a known event type" });
    const rows = await pool.query(RETENTION_SQL, [...baseParams(filters), event]);
    return { ...describe(filters), event, cohorts: rows.rows };
  });

  app.get<{ Querystring: Query }>("/api/reports/pages", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const page = request.query.page ?? null;
    if (page !== null && !/^\/[^\s]{0,200}$/.test(page)) return sendError(reply, { status: 400, code: "INVALID_PAGE", message: "page must be a path like /basket.html" });
    const params = baseParams(filters);
    const [pages, totals] = await Promise.all([pool.query(PAGES_SQL, params), pool.query(VISIT_TOTALS_SQL, params)]);
    const chosen = page ?? (pages.rows[0]?.page as string | undefined) ?? null;
    const flow = chosen ? (await pool.query<{ side: string; page: string; views: number }>(FLOW_SQL, [...params, chosen])).rows : [];
    return {
      ...describe(filters),
      totals: totals.rows[0],
      pages: pages.rows,
      flow: {
        page: chosen,
        from: flow.filter((r) => r.side === "from").slice(0, 8).map(({ page: p, views }) => ({ page: p, views })),
        to: flow.filter((r) => r.side === "to").slice(0, 8).map(({ page: p, views }) => ({ page: p, views })),
      },
    };
  });

  // Multi-app adoption & workforce reach across connected apps/sources.
  app.get<{ Querystring: Query }>("/api/reports/adoption", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const params = baseParams(filters);
    const byKey = request.query.by ?? "locationId";
    const ALLOWED_ATTRS: Record<string, string> = {
      locationId: "Location",
      persona: "Persona",
      shiftCode: "Shift",
      grade: "Grade",
      language: "Language",
    };
    const attrLabel = ALLOWED_ATTRS[byKey];
    if (!attrLabel) {
      return sendError(reply, { status: 400, code: "INVALID_DIMENSION", message: `by must be one of: ${Object.keys(ALLOWED_ATTRS).join(", ")}` });
    }
    const convEvent = primaryConversionEvent();
    const [apps, traits, totals] = await Promise.all([
      pool.query<{
        sourceId: string; name: string; kind: string; people: number; events: number;
        completions: number; avgClicks: number | null; avgMs: number | null;
      }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT COALESCE(ev.source_id, 'direct') AS "sourceId",
                COALESCE(s.name, ev.source_id, 'Direct') AS name,
                COALESCE(s.kind, 'web') AS kind,
                count(DISTINCT ev.person_id)::int AS people,
                count(ev.id)::int AS events,
                (count(ev.id) FILTER (WHERE ev.type = '${convEvent}'))::int AS completions,
                round(avg((ev.payload->>'clicks')::numeric) FILTER (WHERE ev.type = 'task.completed'), 1)::float AS "avgClicks",
                round(avg((ev.payload->>'ms')::numeric) FILTER (WHERE ev.type = 'task.completed'))::int AS "avgMs"
         FROM ev
         LEFT JOIN sources s ON s.id = ev.source_id
         GROUP BY 1, 2, 3
         ORDER BY people DESC, events DESC, 1`,
        params,
      ),
      pool.query<{
        value: string; people: number; events: number; completions: number; appsUsed: number;
      }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT COALESCE(pr.attributes->>$7, 'Unspecified') AS value,
                count(DISTINCT ev.person_id)::int AS people,
                count(ev.id)::int AS events,
                (count(ev.id) FILTER (WHERE ev.type = '${convEvent}'))::int AS completions,
                count(DISTINCT ev.source_id)::int AS "appsUsed"
         FROM ev
         LEFT JOIN profiles pr ON pr.person_id = ev.person_id
         GROUP BY 1
         ORDER BY people DESC, events DESC, 1`,
        [...params, byKey],
      ),
      pool.query<{ totalPeople: number; multiAppPeople: number; activeSources: number }>(
        `WITH ev AS (${FILTERED_EVENTS}),
         per_person AS (
           SELECT person_id, count(DISTINCT source_id) FILTER (WHERE source_id IS NOT NULL) AS n_src
           FROM ev GROUP BY person_id
         )
         SELECT (SELECT count(*)::int FROM per_person) AS "totalPeople",
                (SELECT count(*) FILTER (WHERE n_src > 1)::int FROM per_person) AS "multiAppPeople",
                (SELECT count(DISTINCT source_id) FILTER (WHERE source_id IS NOT NULL)::int FROM ev) AS "activeSources"`,
        params,
      ),
    ]);
    return {
      ...describe(filters),
      by: byKey,
      byLabel: attrLabel,
      totals: totals.rows[0] ?? { totalPeople: 0, multiAppPeople: 0, activeSources: 0 },
      apps: apps.rows,
      traits: traits.rows,
    };
  });
}


