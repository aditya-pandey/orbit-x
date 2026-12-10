// Segment rules: their shape (a JSON Schema), how a rule becomes SQL, how it
// reads in plain words, and how memberships are brought up to date.
// Adobe equivalent: Segmentation Service (batch evaluation) and the segment
// builder's rule model.

import { queueChanges } from "./destinations.ts";
import type pg from "pg";
import { pool } from "./db.ts";
import { eventLabel } from "./schemas.ts";

// ---------- The shape of a rule ----------

const OPERATORS = { ">=": ">=", "<=": "<=", "=": "=" } as const;

// A rule is "all of these conditions". Each condition has a kind, and each
// kind has exactly the fields it needs (additionalProperties: false).
export const ruleSchema = {
  type: "object",
  required: ["all"],
  additionalProperties: false,
  properties: {
    all: {
      type: "array",
      minItems: 1,
      maxItems: 10,
      items: {
        oneOf: [
          {
            type: "object",
            required: ["kind", "value"],
            additionalProperties: false,
            properties: { kind: { const: "member_status" }, value: { enum: ["known", "unknown"] } },
          },
          {
            type: "object",
            required: ["kind", "sourceId"],
            additionalProperties: false,
            properties: {
              kind: { const: "source_used" },
              sourceId: { type: "string", pattern: "^[a-z0-9._-]{1,60}$" },
            },
          },
          {
            type: "object",
            required: ["kind", "eventType", "operator", "count", "withinDays"],
            additionalProperties: false,
            properties: {
              kind: { const: "event_count" },
              eventType: { type: "string", pattern: "^[a-z0-9._-]{1,80}$" },
              operator: { enum: Object.keys(OPERATORS) },
              count: { type: "integer", minimum: 0, maximum: 1000 },
              withinDays: { type: "integer", minimum: 1, maximum: 366 },
            },
          },
          {
            type: "object",
            required: ["kind", "key", "value"],
            additionalProperties: false,
            properties: {
              kind: { const: "attribute_equals" },
              key: { type: "string", pattern: "^[A-Za-z0-9_]{1,40}$" },
              value: { type: "string", minLength: 1, maxLength: 80 },
            },
          },
          {
            type: "object",
            required: ["kind", "key", "values"],
            additionalProperties: false,
            properties: {
              kind: { const: "attribute_in" },
              key: { type: "string", pattern: "^[A-Za-z0-9_]{1,40}$" },
              values: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 80 } },
            },
          },
          {
            type: "object",
            required: ["kind", "key", "minDays", "maxDays"],
            additionalProperties: false,
            properties: {
              kind: { const: "attribute_days_since" },
              key: { type: "string", pattern: "^[A-Za-z0-9_]{1,40}$" },
              minDays: { type: "integer", minimum: 0, maximum: 36500 },
              maxDays: { type: "integer", minimum: 0, maximum: 36500 },
            },
          },
        ],
      },
    },
  },
} as const;

export type Condition =
  | { kind: "member_status"; value: "known" | "unknown" }
  | { kind: "source_used"; sourceId: string }
  | { kind: "event_count"; eventType: string; operator: keyof typeof OPERATORS; count: number; withinDays: number }
  | { kind: "attribute_equals"; key: string; value: string }
  | { kind: "attribute_in"; key: string; values: string[] }
  | { kind: "attribute_days_since"; key: string; minDays: number; maxDays: number };
export type Rule = { all: Condition[] };

// ---------- Plain words ----------

const EVENT_NAMES: Record<string, [string, string]> = {
  "screen.viewed": ["screen view", "screen views"],
  "task.started": ["task start", "task starts"],
  "task.completed": ["task completion", "task completions"],
  "task.abandoned": ["task drop-off", "task drop-offs"],
  "page.viewed": ["page view", "page views"],
  "link.clicked": ["link click", "link clicks"],
  "form.submitted": ["form submission", "form submissions"],
  "user.identified": ["identification", "identifications"],
  "nudge.displayed": ["nudge shown", "nudges shown"],
  "nudge.clicked": ["nudge click", "nudge clicks"],
  "offer.displayed": ["nudge shown", "nudges shown"],
  "offer.clicked": ["nudge click", "nudge clicks"],
};
const OPERATOR_WORDS = { ">=": "at least", "<=": "at most", "=": "exactly" } as const;

// Each condition reads as the end of "People who ...".
export function describeCondition(condition: Condition): string {
  switch (condition.kind) {
    case "member_status":
      return condition.value === "known" ? "are identified users" : "are anonymous visitors";
    case "source_used":
      return `used app "${condition.sourceId}"`;
    case "event_count": {
      const [one, many] = EVENT_NAMES[condition.eventType] ?? eventLabel(condition.eventType);
      const days = condition.withinDays === 1 ? "day" : `${condition.withinDays} days`;
      return `have ${OPERATOR_WORDS[condition.operator]} ${condition.count} ${condition.count === 1 ? one : many} in the last ${days}`;
    }
    case "attribute_equals":
      return `have ${condition.key} = "${condition.value}"`;
    case "attribute_in":
      return `have ${condition.key} in (${condition.values.join(", ")})`;
    case "attribute_days_since":
      return `have ${condition.key} between ${condition.minDays} and ${condition.maxDays} days ago`;
  }
}

export function describeRule(rule: Rule): string {
  return `People who ${rule.all.map(describeCondition).join(" and ")}`;
}

// ---------- From rule to SQL ----------

// Every person with a saved profile, with the facts rules can test. A person
// is test traffic if they are a TEST-* / PF-9xxx member or have no real events at all.
const PEOPLE_SQL = `
  SELECT pr.person_id, pr.member_number, pr.sources_used, pr.attributes,
         (COALESCE(pr.member_number LIKE 'TEST-%' OR pr.member_number LIKE 'PF-9%', false)
          OR NOT EXISTS (SELECT 1 FROM analytics_events a
                         WHERE a.person_id = pr.person_id AND NOT a.is_test)) AS is_test
  FROM profiles pr`;

// Each condition becomes a fixed piece of SQL. Values never go into the SQL
// text: they become $1, $2, ... parameters. The operator is looked up in
// OPERATORS, so only ">=", "<=" or "=" can ever appear.
function conditionSql(condition: Condition, param: (value: unknown) => string): string {
  switch (condition.kind) {
    case "member_status":
      return condition.value === "known" ? "p.member_number IS NOT NULL" : "p.member_number IS NULL";
    case "source_used":
      return `${param(condition.sourceId)} = ANY (p.sources_used)`;
    case "event_count":
      // Double-clicks count once, as in reports (Phase 4).
      return `(SELECT count(*) FROM analytics_events a
               WHERE a.person_id = p.person_id
                 AND a.type = ${param(condition.eventType)}
                 AND NOT a.is_repeat
                 AND a.event_time >= now() - make_interval(days => ${param(condition.withinDays)}))
              ${OPERATORS[condition.operator]} ${param(condition.count)}`;
    case "attribute_equals":
      return `p.attributes->>${param(condition.key)} = ${param(condition.value)}`;
    case "attribute_in":
      return `p.attributes->>${param(condition.key)} = ANY (${param(condition.values)}::text[])`;
    case "attribute_days_since": {
      const k = param(condition.key);
      return `(p.attributes->>${k} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               AND (CURRENT_DATE - (p.attributes->>${k})::date) BETWEEN ${param(condition.minDays)} AND ${param(condition.maxDays)})`;
    }
  }
}

// Returns SQL that lists the people matching the rule, and its parameters.
// firstParam lets the caller put its own parameters before these.
export function ruleToSql(rule: Rule, firstParam = 1): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const param = (value: unknown) => {
    params.push(value);
    return `$${firstParam + params.length - 1}`;
  };
  const where = rule.all.map((condition) => `(${conditionSql(condition, param)})`).join("\n  AND ");
  return { sql: `SELECT p.person_id, p.is_test FROM (${PEOPLE_SQL}) p\n  WHERE ${where}`, params };
}

// ---------- Keeping memberships up to date ----------

type Log = { info: (message: string) => void; error: (message: string) => void };
type SegmentRow = { id: string; name: string; rule: Rule };

// Brings one segment's members up to date in one transaction, so readers
// never see it half done. Returns how many people entered and left.
async function evaluateSegment(client: pg.PoolClient, segment: SegmentRow): Promise<{ entered: number; exited: number }> {
  // $1 is the segment's ID; the rule's own values follow as $2, $3, ...
  const { sql, params } = ruleToSql(segment.rule, 2);
  // REPEATABLE READ: both statements below see the data exactly as it was
  // when the first one started, so a click arriving in between can't make
  // someone both leave and fail to enter.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    // People in the segment who no longer match: their stay ends now (exited).
    const exited = await client.query<{ person_id: string; is_test: boolean }>(
      `UPDATE segment_members m SET exited_at = now()
       WHERE m.segment_id = $1 AND m.exited_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM (${sql}) x WHERE x.person_id = m.person_id)
       RETURNING m.person_id, m.is_test`,
      [segment.id, ...params],
    );
    // People who match but aren't in yet: a new stay starts now (realized).
    const entered = await client.query<{ person_id: string; is_test: boolean }>(
      `INSERT INTO segment_members (segment_id, person_id, is_test)
       SELECT $1, x.person_id, x.is_test FROM (${sql}) x
       WHERE NOT EXISTS (SELECT 1 FROM segment_members m
                         WHERE m.segment_id = $1 AND m.person_id = x.person_id AND m.exited_at IS NULL)
       RETURNING person_id, is_test`,
      [segment.id, ...params],
    );
    // Destinations hear about it in the same transaction (the outbox), so a
    // change is queued if and only if it really happened.
    await queueChanges(client, segment.id, "exited", exited.rows);
    await queueChanges(client, segment.id, "entered", entered.rows);
    await client.query("UPDATE segments SET evaluated_at = now() WHERE id = $1", [segment.id]);
    await client.query("COMMIT");
    return { entered: entered.rowCount ?? 0, exited: exited.rowCount ?? 0 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Evaluates every segment, or only the one with segmentId. Called after each
// profile rebuild (Adobe: batch segmentation, but every few seconds instead
// of once a day) and when a segment is created.
export async function evaluateSegments(log: Log, segmentId?: string): Promise<void> {
  const client = await pool.connect();
  try {
    const segments = await client.query<SegmentRow>(
      "SELECT id, name, rule FROM segments WHERE $1::uuid IS NULL OR id = $1 ORDER BY name",
      [segmentId ?? null],
    );
    const changes: string[] = [];
    for (const segment of segments.rows) {
      const { entered, exited } = await evaluateSegment(client, segment);
      if (entered || exited) changes.push(`${segment.name} +${entered} -${exited}`);
    }
    log.info(`segments evaluated${changes.length ? `: ${changes.join(", ")}` : ", no changes"}`);
  } finally {
    // Always hand the connection back to the pool, even after an error.
    client.release();
  }
}
