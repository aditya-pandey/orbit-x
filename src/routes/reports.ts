// GET /api/reports/trend, /breakdown and /funnel: counts over the
// analytics_events data view for a date range, in the reporting time zone.
// Adobe equivalent: CJA's line chart, Freeform table and Fallout, reading
// from a data view.

import type { FastifyInstance, FastifyReply } from "fastify";
import { currentSpace, pool } from "../db.ts";
import { listSchemas } from "../schemas.ts";

// Each workspace sets its main conversion (the event and what to call it)
// and the time zone its reports count days in (CJA: the data view's time
// zone). Both are read from the sandbox the request runs in.
export function primaryConversionEvent(): string {
  return currentSpace().settings.primaryConversionEvent;
}
export function primaryConversionLabel(): string {
  return currentSpace().settings.primaryConversionLabel;
}
export function reportTimeZone(): string {
  return currentSpace().settings.timeZone;
}

const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;
const MAX_HOURLY_DAYS = 7;
const DAY_MS = 86_400_000;

type Query = { from?: string; to?: string; granularity?: string; dimension?: string; traffic?: string; segment?: string; source?: string };
export type ReportError = { status: number; code: string; message: string };
type Range = { from: string; to: string; toExclusive: string; days: number };
export type Filters = Range & { test: boolean; segmentId: string | null; sourceId: string | null };

// Today's date in the reporting time zone, as YYYY-MM-DD ("en-CA" writes dates that way).
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: reportTimeZone() }).format(new Date());
}

// Dates are handled as plain calendar days (no time, no zone), so adding a
// day can never be thrown off by a clock change.
function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

// The pattern checks the shape; the round trip catches 2026-02-30, which
// JavaScript would quietly roll over to 2 March; Number.isNaN catches month 13.
function isRealDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  if (Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return false;
  return addDays(day, 0) === day;
}

function rangeError(message: string): ReportError {
  return { status: 400, code: "INVALID_RANGE", message };
}

// from and to are both included. Missing values mean "the last 30 days".
function parseRange(query: Query): Range | ReportError {
  const to = query.to ?? today();
  const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (!isRealDay(from) || !isRealDay(to)) return rangeError("from and to must be dates like 2026-12-04");
  if (from > to) return rangeError("from must be on or before to");
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days > MAX_DAYS) return rangeError(`a report can cover at most ${MAX_DAYS} days`);
  return { from, to, toExclusive: addDays(to, 1), days };
}

// Real traffic by default. traffic=test shows only test traffic, which the
// smoke test uses to check the counting without touching real reports.
export function parseFilters(query: Query): Filters | ReportError {
  if (query.traffic !== undefined && query.traffic !== "real" && query.traffic !== "test") {
    return { status: 400, code: "INVALID_TRAFFIC", message: "traffic must be real or test" };
  }
  const range = parseRange(query);
  if ("code" in range) return range;
  // segment=<audience id> limits every count to people in that audience now
  // (Adobe: a segment applied to the whole project).
  const segmentId = query.segment ? String(query.segment).toLowerCase() : null;
  if (segmentId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(segmentId)) {
    return { status: 400, code: "INVALID_SEGMENT", message: "segment must be an audience id" };
  }
  const sourceId = query.source ? String(query.source).trim() : null;
  if (sourceId && !/^[a-z0-9._-]{1,60}$/.test(sourceId)) {
    return { status: 400, code: "INVALID_SOURCE", message: "source must be a source id" };
  }
  return { ...range, test: query.traffic === "test", segmentId, sourceId };
}

export function sendError(reply: FastifyReply, error: ReportError): FastifyReply {
  return reply.code(error.status).send({ error: { code: error.code, message: error.message } });
}

// The events a report may count: the right traffic, no double-clicks, and
// inside the range. Parameters: $1 zone, $2 test, $3 first day, $4 day after
// the last, $5 audience id or null, $6 source id or null.
export const FILTERED_EVENTS = `
  SELECT * FROM analytics_events
  WHERE is_test = $2
    AND NOT is_repeat
    AND event_time >= ($3::timestamp AT TIME ZONE $1)
    AND event_time <  ($4::timestamp AT TIME ZONE $1)
    AND ($5::uuid IS NULL OR person_id IN (
          SELECT m.person_id FROM segment_members m
           WHERE m.segment_id = $5::uuid AND m.exited_at IS NULL))
    AND ($6::text IS NULL OR source_id = $6::text)`;

// The four metrics every report uses. Visitors are browsers/devices;
// people are after identity stitching.
const metrics = () => `
  count(ev.id)::int                    AS events,
  count(DISTINCT ev.visitor_id)::int   AS visitors,
  count(DISTINCT ev.person_id)::int    AS people,
  (count(ev.id) FILTER (WHERE ev.type = '${primaryConversionEvent()}'))::int AS bookings`;

const trendSql = () => `
  WITH ev AS (${FILTERED_EVENTS}),
  buckets AS (
    SELECT generate_series($3::timestamp, $4::timestamp - $8::interval, $8::interval) AS bucket
  )
  SELECT to_char(b.bucket, 'YYYY-MM-DD"T"HH24:MI') AS bucket, ${metrics()}
  FROM buckets b
  LEFT JOIN ev ON date_trunc($7, ev.event_time AT TIME ZONE $1) = b.bucket
  GROUP BY b.bucket
  ORDER BY b.bucket`;

const totalsSql = () => `WITH ev AS (${FILTERED_EVENTS}) SELECT ${metrics()} FROM ev`;

// Breakdown dimensions are built dynamically from the workspace's active
// event schemas so every workspace sees only the dimensions relevant to it.
type DimensionDef = { key: string; label: string; sql: string; needsProfiles?: boolean; needsSources?: boolean };
const ATTR_KEY_RE = /^[A-Za-z0-9_]{1,40}$/;

function humanizeKey(key: string): string {
  return key
    .replace(/Id$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
}

function getDimensions(): DimensionDef[] {
  const schemas = listSchemas();
  const types = new Set(schemas.map((s) => s.type));
  const dims: DimensionDef[] = [
    { key: "type", label: "Event type", sql: "ev.type" },
    { key: "source", label: "App / Source", sql: "COALESCE(src.name, ev.source_id, 'Direct')", needsSources: true },
  ];

  if (types.has("screen.viewed") || types.has("error.shown")) {
    dims.push({ key: "screen", label: "Screen", sql: "COALESCE(ev.payload->>'screen', 'Unspecified')" });
  }
  if (types.has("task.started") || types.has("task.completed")) {
    dims.push({ key: "task", label: "Task", sql: "COALESCE(ev.payload->>'task', 'Unspecified')" });
  }

  // Expose profile.updated string attributes automatically as breakdown dimensions.
  const profileSchema = schemas.find((s) => s.type === "profile.updated");
  const props = (profileSchema?.payloadSchema as { properties?: Record<string, { type?: string; pattern?: string }> } | undefined)?.properties;
  if (props) {
    for (const [key, spec] of Object.entries(props)) {
      if (!ATTR_KEY_RE.test(key) || spec?.type !== "string" || spec?.pattern?.includes("[0-9]{4}")) continue;
      dims.push({
        key: `attr_${key}`,
        label: humanizeKey(key),
        sql: `COALESCE(pr.attributes->>'${key}', 'Unspecified')`,
        needsProfiles: true,
      });
    }
  }

  dims.push({
    key: "identity_status",
    label: "Identity status",
    sql: "CASE WHEN ev.member_number IS NULL THEN 'Anonymous visitor' ELSE 'Identified user' END",
  });
  return dims;
}

function breakdownSql(dim: DimensionDef): string {
  const joins = [
    dim.needsProfiles ? "LEFT JOIN profiles pr ON pr.person_id = ev.person_id" : "",
    dim.needsSources ? "LEFT JOIN sources src ON src.id = ev.source_id" : "",
  ].filter(Boolean).join("\n    ");
  return `
    WITH ev AS (${FILTERED_EVENTS})
    SELECT ${dim.sql} AS value, ${metrics()}
    FROM ev
    ${joins}
    GROUP BY 1
    ORDER BY events DESC, value`;
}

// Legacy starter funnel (when booking & stand schemas are active).
const STARTER_FUNNEL_SQL = `
  WITH ev AS (${FILTERED_EVENTS}),
  visited AS (
    SELECT person_id, min(event_time) AS at FROM ev GROUP BY person_id
  ),
  clicked AS (
    SELECT v.person_id, min(e.event_time) AS at
    FROM visited v JOIN ev e ON e.person_id = v.person_id
     AND e.type = 'booking.button_clicked' AND e.event_time >= v.at
    GROUP BY v.person_id
  ),
  signed_in AS (
    SELECT c.person_id, min(e.event_time) AS at
    FROM clicked c JOIN ev e ON e.person_id = c.person_id
     AND e.type = 'member.signed_in' AND e.event_time >= c.at
    GROUP BY c.person_id
  ),
  chose_stand AS (
    SELECT s.person_id
    FROM signed_in s JOIN ev e ON e.person_id = s.person_id
     AND e.type = 'stand.preference_saved' AND e.event_time >= s.at
    GROUP BY s.person_id
  )
  SELECT (SELECT count(*) FROM visited)::int     AS s1,
         (SELECT count(*) FROM clicked)::int     AS s2,
         (SELECT count(*) FROM signed_in)::int   AS s3,
         (SELECT count(*) FROM chose_stand)::int AS s4`;

// Generic task completion funnel (when task.started & task.completed schemas are active).
const TASK_FUNNEL_SQL = `
  WITH ev AS (${FILTERED_EVENTS}),
  active AS (
    SELECT person_id, min(event_time) AS at FROM ev GROUP BY person_id
  ),
  viewed AS (
    SELECT a.person_id, min(e.event_time) AS at
    FROM active a JOIN ev e ON e.person_id = a.person_id
     AND e.type IN ('screen.viewed', 'page.viewed') AND e.event_time >= a.at
    GROUP BY a.person_id
  ),
  started AS (
    SELECT v.person_id, min(e.event_time) AS at
    FROM viewed v JOIN ev e ON e.person_id = v.person_id
     AND e.type = 'task.started' AND e.event_time >= v.at
    GROUP BY v.person_id
  ),
  completed AS (
    SELECT s.person_id
    FROM started s JOIN ev e ON e.person_id = s.person_id
     AND e.type = 'task.completed' AND e.event_time >= s.at
    GROUP BY s.person_id
  )
  SELECT (SELECT count(*) FROM active)::int    AS s1,
         (SELECT count(*) FROM viewed)::int    AS s2,
         (SELECT count(*) FROM started)::int   AS s3,
         (SELECT count(*) FROM completed)::int AS s4`;

// Fallback generic activation funnel.
const genericFunnelSql = () => `
  WITH ev AS (${FILTERED_EVENTS}),
  active AS (
    SELECT person_id, min(event_time) AS at FROM ev GROUP BY person_id
  ),
  identified AS (
    SELECT a.person_id, min(e.event_time) AS at
    FROM active a JOIN ev e ON e.person_id = a.person_id
     AND e.member_number IS NOT NULL AND e.event_time >= a.at
    GROUP BY a.person_id
  ),
  converted AS (
    SELECT i.person_id
    FROM identified i JOIN ev e ON e.person_id = i.person_id
     AND e.type = '${primaryConversionEvent()}' AND e.event_time >= i.at
    GROUP BY i.person_id
  )
  SELECT (SELECT count(*) FROM active)::int     AS s1,
         (SELECT count(*) FROM identified)::int AS s2,
         (SELECT count(*) FROM converted)::int  AS s3`;

export function baseParams(filters: Filters): unknown[] {
  return [reportTimeZone(), filters.test, filters.from, filters.toExclusive, filters.segmentId, filters.sourceId];
}

export function describe(filters: Filters) {
  return {
    segmentId: filters.segmentId,
    sourceId: filters.sourceId,
    from: filters.from,
    to: filters.to,
    timeZone: reportTimeZone(),
    traffic: filters.test ? "test" : "real",
    conversionEvent: primaryConversionEvent(),
    conversionLabel: primaryConversionLabel(),
  };
}

export async function reportsRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: Query }>("/api/reports/trend", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const granularity = request.query.granularity ?? "day";
    if (granularity !== "day" && granularity !== "hour") {
      return sendError(reply, { status: 400, code: "INVALID_GRANULARITY", message: "granularity must be day or hour" });
    }
    if (granularity === "hour" && filters.days > MAX_HOURLY_DAYS) {
      return sendError(reply, rangeError(`hourly reports can cover at most ${MAX_HOURLY_DAYS} days`));
    }
    const params = baseParams(filters);
    const [rows, totals] = await Promise.all([
      pool.query(trendSql(), [...params, granularity, `1 ${granularity}`]),
      pool.query(totalsSql(), params),
    ]);
    return { ...describe(filters), granularity, rows: rows.rows, totals: totals.rows[0] };
  });

  app.get<{ Querystring: Query }>("/api/reports/breakdown", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const dims = getDimensions();
    const rawDim = request.query.dimension ?? "type";
    const chosen = dims.find((d) => d.key === rawDim)
      ?? (rawDim === "member_status" ? dims.find((d) => d.key === "identity_status") : undefined);
    if (!chosen) {
      return sendError(reply, {
        status: 400,
        code: "INVALID_DIMENSION",
        message: `dimension must be one of: ${dims.map((d) => d.key).join(", ")}`,
      });
    }
    const params = baseParams(filters);
    const [rows, totals] = await Promise.all([
      pool.query(breakdownSql(chosen), params),
      pool.query(totalsSql(), params),
    ]);
    return {
      ...describe(filters),
      dimension: chosen.key,
      dimensionLabel: chosen.label,
      availableDimensions: dims.map(({ key, label }) => ({ key, label })),
      rows: rows.rows,
      totals: totals.rows[0],
    };
  });

  app.get<{ Querystring: Query }>("/api/reports/funnel", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const types = new Set(listSchemas().map((s) => s.type));
    const availableDimensions = getDimensions().map(({ key, label }) => ({ key, label }));
    if (types.has("task.started") && types.has("task.completed")) {
      const counts = (await pool.query(TASK_FUNNEL_SQL, baseParams(filters))).rows[0];
      return {
        ...describe(filters),
        availableDimensions,
        steps: [
          { step: "Active people", people: counts.s1 },
          { step: "Viewed a screen", people: counts.s2 },
          { step: "Started a task", people: counts.s3 },
          { step: "Completed a task", people: counts.s4 },
        ],
      };
    }
    const counts = (await pool.query(genericFunnelSql(), baseParams(filters))).rows[0];
    return {
      ...describe(filters),
      availableDimensions,
      steps: [
        { step: "Active people", people: counts.s1 },
        { step: "Identified", people: counts.s2 },
        { step: primaryConversionLabel(), people: counts.s3 },
      ],
    };
  });

  // Generic task experience report (ACT = avg clicks/task, ACTT = avg ms/task)
  // computed from task.started, task.completed and task.abandoned events.
  app.get<{ Querystring: Query }>("/api/reports/tasks", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const result = await pool.query(
      `WITH ev AS (${FILTERED_EVENTS})
       SELECT ev.payload->>'task' AS task,
              (count(*) FILTER (WHERE ev.type = 'task.started'))::int AS starts,
              (count(*) FILTER (WHERE ev.type = 'task.completed'))::int AS completions,
              (count(*) FILTER (WHERE ev.type = 'task.abandoned'))::int AS abandons,
              round(avg((ev.payload->>'clicks')::numeric) FILTER (WHERE ev.type = 'task.completed'), 1)::float AS "avgClicks",
              round(avg((ev.payload->>'ms')::numeric) FILTER (WHERE ev.type = 'task.completed'))::int AS "avgMs"
       FROM ev
       WHERE ev.type IN ('task.started', 'task.completed', 'task.abandoned')
         AND ev.payload->>'task' IS NOT NULL
       GROUP BY 1
       ORDER BY starts DESC, task`,
      baseParams(filters),
    );
    const tasks = result.rows.map((r: { starts: number; completions: number } & Record<string, unknown>) => ({
      ...r,
      completionRate: r.starts === 0 ? null : Math.round((r.completions / r.starts) * 1000) / 10,
    }));
    return { ...describe(filters), tasks };
  });

  // Generic 4-pillar Experience Score (Completion, Effort/ACT, Speed/ACTT, Reliability)
  // with weakest-link blend, confidence band, coverage %, and micro-pulse sentiment overlay.
  app.get<{ Querystring: Query }>("/api/reports/experience-score", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const params = baseParams(filters);

    const [taskRes, errRes, pulseRes, covRes] = await Promise.all([
      pool.query<{
        task: string; starts: number; completions: number; abandons: number;
        avgClicks: number | null; avgMs: number | null;
      }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT ev.payload->>'task' AS task,
                (count(*) FILTER (WHERE ev.type = 'task.started'))::int AS starts,
                (count(*) FILTER (WHERE ev.type = 'task.completed'))::int AS completions,
                (count(*) FILTER (WHERE ev.type = 'task.abandoned'))::int AS abandons,
                round(avg((ev.payload->>'clicks')::numeric) FILTER (WHERE ev.type = 'task.completed'), 1)::float AS "avgClicks",
                round(avg((ev.payload->>'ms')::numeric) FILTER (WHERE ev.type = 'task.completed'))::int AS "avgMs"
         FROM ev
         WHERE ev.type IN ('task.started', 'task.completed', 'task.abandoned')
           AND ev.payload->>'task' IS NOT NULL
         GROUP BY 1
         ORDER BY starts DESC, task`,
        params,
      ),
      pool.query<{ errors: number; views: number }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT (count(*) FILTER (WHERE ev.type = 'error.shown'))::int AS errors,
                (count(*) FILTER (WHERE ev.type IN ('screen.viewed', 'task.started')))::int AS views
         FROM ev`,
        params,
      ),
      pool.query<{ total: number; positive: number }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT count(*)::int AS total,
                (count(*) FILTER (WHERE (ev.payload->>'helpful') = 'true'))::int AS positive
         FROM ev
         WHERE ev.type = 'pulse.answered'`,
        params,
      ),
      pool.query<{ activePeople: number; totalProfiles: number }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT (SELECT count(DISTINCT person_id)::int FROM ev) AS "activePeople",
                (SELECT count(*)::int FROM profiles) AS "totalProfiles"`,
        params,
      ),
    ]);

    const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
    const scoreClicks = (clicks: number | null) => clicks === null ? 85 : clamp(100 - Math.max(0, clicks - 4) * 8);
    const scoreMs = (ms: number | null) => ms === null ? 85 : clamp(100 - Math.max(0, (ms / 1000) - 20) * 1.4);

    let totalStarts = 0;
    let totalCompletions = 0;
    let weightedClicks = 0;
    let weightedMs = 0;
    let completedWithMetrics = 0;

    const tasks = taskRes.rows.map((r) => {
      totalStarts += r.starts;
      totalCompletions += r.completions;
      if (r.completions > 0 && r.avgClicks !== null) {
        weightedClicks += r.avgClicks * r.completions;
        weightedMs += (r.avgMs ?? 0) * r.completions;
        completedWithMetrics += r.completions;
      }
      const comp = r.starts > 0 ? clamp((r.completions / r.starts) * 100) : 100;
      const eff = scoreClicks(r.avgClicks);
      const spd = scoreMs(r.avgMs);
      const tScore = clamp(0.55 * ((comp + eff + spd) / 3) + 0.45 * Math.min(comp, eff, spd));
      return {
        ...r,
        completionRate: r.starts === 0 ? null : Math.round((r.completions / r.starts) * 1000) / 10,
        score: tScore,
      };
    });

    const completion = totalStarts > 0 ? clamp((totalCompletions / totalStarts) * 100) : 92;
    const avgClicks = completedWithMetrics > 0 ? weightedClicks / completedWithMetrics : null;
    const avgMs = completedWithMetrics > 0 ? weightedMs / completedWithMetrics : null;
    const effort = scoreClicks(avgClicks);
    const speed = scoreMs(avgMs);
    const errRow = errRes.rows[0] ?? { errors: 0, views: 0 };
    const reliability = errRow.views > 0 ? clamp(100 - (errRow.errors / errRow.views) * 100 * 4) : 98;

    const pillars = [
      { key: "completion", label: "Completion", score: completion },
      { key: "effort", label: "Effort (ACT)", score: effort },
      { key: "speed", label: "Speed (ACTT)", score: speed },
      { key: "reliability", label: "Reliability", score: reliability },
    ];
    const avgPillar = pillars.reduce((s, p) => s + p.score, 0) / pillars.length;
    const weakest = pillars.reduce((min, p) => (p.score < min.score ? p : min), pillars[0]!);
    const composite = clamp(0.55 * avgPillar + 0.45 * weakest.score);

    const pulseRow = pulseRes.rows[0] ?? { total: 0, positive: 0 };
    const covRow = covRes.rows[0] ?? { activePeople: 0, totalProfiles: 0 };
    const coveragePct = covRow.totalProfiles > 0 ? Math.min(100, Math.round((covRow.activePeople / covRow.totalProfiles) * 100)) : 0;
    const confidence = totalStarts >= 30 ? "high" : totalStarts >= 10 ? "medium" : "low";

    return {
      ...describe(filters),
      score: composite,
      weakestPillar: weakest.key,
      confidence,
      sampleSize: totalStarts,
      coveragePct,
      pillars,
      pulse: {
        responses: pulseRow.total,
        positiveRate: pulseRow.total > 0 ? Math.round((pulseRow.positive / pulseRow.total) * 100) : null,
      },
      tasks,
    };
  });

  // Generic drop-off step funnel across task.abandoned & flow.step events.
  app.get<{ Querystring: Query }>("/api/reports/step-funnel", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const params = baseParams(filters);
    const [dropoffs, flowSteps] = await Promise.all([
      pool.query<{ task: string; step: string; abandons: number; avgMs: number | null }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT ev.payload->>'task' AS task,
                COALESCE(ev.payload->>'atStep', 'unknown') AS step,
                count(*)::int AS abandons,
                round(avg((ev.payload->>'ms')::numeric))::int AS "avgMs"
         FROM ev
         WHERE ev.type = 'task.abandoned' AND ev.payload->>'task' IS NOT NULL
         GROUP BY 1, 2
         ORDER BY abandons DESC, task, step
         LIMIT 20`,
        params,
      ),
      pool.query<{ flow: string; step: string; people: number; events: number }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT ev.payload->>'flow' AS flow,
                ev.payload->>'step' AS step,
                count(DISTINCT ev.person_id)::int AS people,
                count(*)::int AS events
         FROM ev
         WHERE ev.type = 'flow.step' AND ev.payload->>'flow' IS NOT NULL
         GROUP BY 1, 2
         ORDER BY flow, step`,
        params,
      ),
    ]);
    return { ...describe(filters), dropoffs: dropoffs.rows, flowSteps: flowSteps.rows };
  });

  // Generic A/B experiment lift report comparing control vs treatment variants.
  app.get<{ Querystring: Query }>("/api/reports/experiments", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const res = await pool.query<{
      experimentKey: string; variant: string; exposedPeople: number;
      completions: number; avgClicks: number | null; avgMs: number | null;
    }>(
      `WITH ev AS (${FILTERED_EVENTS}),
       exposures AS (
         SELECT ev.payload->>'experimentKey' AS exp_key,
                ev.payload->>'variant' AS variant,
                ev.person_id,
                min(ev.event_time) AS first_seen
         FROM ev
         WHERE ev.type = 'experiment.exposed'
           AND ev.payload->>'experimentKey' IS NOT NULL
           AND ev.payload->>'variant' IS NOT NULL
         GROUP BY 1, 2, 3
       ),
       comps AS (
         SELECT ev.person_id,
                (ev.payload->>'clicks')::numeric AS clicks,
                (ev.payload->>'ms')::numeric AS ms,
                ev.event_time
         FROM ev
         WHERE ev.type = 'task.completed'
       )
       SELECT x.exp_key AS "experimentKey",
              x.variant,
              count(DISTINCT x.person_id)::int AS "exposedPeople",
              count(c.person_id)::int AS completions,
              round(avg(c.clicks), 1)::float AS "avgClicks",
              round(avg(c.ms))::int AS "avgMs"
       FROM exposures x
       LEFT JOIN comps c ON c.person_id = x.person_id AND c.event_time >= x.first_seen
       GROUP BY 1, 2
       ORDER BY 1, 2`,
      baseParams(filters),
    );
    return { ...describe(filters), experiments: res.rows };
  });

  // Approval turnaround SLA & reversal (undo) health across NEEV/Ringi/Q2T/MSILQG2.
  app.get<{ Querystring: Query }>("/api/reports/approvals", async (request, reply) => {
    const filters = parseFilters(request.query);
    if ("code" in filters) return sendError(reply, filters);
    const params = baseParams(filters);
    const [bySource, byAction, totals] = await Promise.all([
      pool.query<{
        source: string; decisions: number; undoneCount: number; committed: number; avgMsToDecide: number | null;
      }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT COALESCE(ev.payload->>'source', 'unknown') AS source,
                (count(*) FILTER (WHERE ev.type = 'approval.decided'))::int AS decisions,
                (count(*) FILTER (WHERE ev.type = 'approval.decided' AND (ev.payload->>'undone') = 'true'))::int AS "undoneCount",
                (count(*) FILTER (WHERE ev.type = 'request.committed'))::int AS committed,
                round(avg((ev.payload->>'msToDecide')::numeric) FILTER (WHERE ev.type = 'request.committed'))::int AS "avgMsToDecide"
         FROM ev
         WHERE ev.type IN ('approval.decided', 'request.committed')
         GROUP BY 1
         ORDER BY (count(*)) DESC, 1`,
        params,
      ),
      pool.query<{ action: string; count: number }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT COALESCE(ev.payload->>'action', 'unknown') AS action,
                count(*)::int AS count
         FROM ev
         WHERE ev.type = 'request.committed'
         GROUP BY 1
         ORDER BY count DESC, 1`,
        params,
      ),
      pool.query<{
        decisions: number; undoneCount: number; committed: number; avgMsToDecide: number | null; p50MsToDecide: number | null;
      }>(
        `WITH ev AS (${FILTERED_EVENTS})
         SELECT (count(*) FILTER (WHERE ev.type = 'approval.decided'))::int AS decisions,
                (count(*) FILTER (WHERE ev.type = 'approval.decided' AND (ev.payload->>'undone') = 'true'))::int AS "undoneCount",
                (count(*) FILTER (WHERE ev.type = 'request.committed'))::int AS committed,
                round(avg((ev.payload->>'msToDecide')::numeric) FILTER (WHERE ev.type = 'request.committed'))::int AS "avgMsToDecide",
                round((percentile_cont(0.5) WITHIN GROUP (ORDER BY (ev.payload->>'msToDecide')::numeric)
                       FILTER (WHERE ev.type = 'request.committed'))::numeric)::int AS "p50MsToDecide"
         FROM ev
         WHERE ev.type IN ('approval.decided', 'request.committed')`,
        params,
      ),
    ]);
    const t = totals.rows[0] ?? { decisions: 0, undoneCount: 0, committed: 0, avgMsToDecide: null, p50MsToDecide: null };
    return {
      ...describe(filters),
      totals: {
        ...t,
        undoRatePct: t.decisions > 0 ? Math.round((t.undoneCount / t.decisions) * 1000) / 10 : null,
      },
      bySource: bySource.rows.map((r) => ({
        ...r,
        undoRatePct: r.decisions > 0 ? Math.round((r.undoneCount / r.decisions) * 1000) / 10 : null,
      })),
      byAction: byAction.rows,
    };
  });
}
