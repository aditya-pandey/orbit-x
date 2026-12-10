// CSV imports (Adobe: batch ingestion). Each row becomes an ordinary event
// with a customer ID, checked by the same event-type rules as /collect, so
// profiles, audiences and analytics treat it like any other event.
//
// Two steps: plan (a dry run, nothing stored, with every row's problem) and
// run (stores the rows that passed). Each row's eventId is worked out from
// its content, so importing the same file twice stores it once.

import { createHash } from "node:crypto";
import { currentSpace, pool } from "./db.ts";
import { parseCsv } from "./csv.ts";
import { scheduleProfileRefresh } from "./profiles.ts";
import { getSchema, validatePayload } from "./schemas.ts";

export const MAX_ROWS = 50_000;
export const MAX_PROBLEMS_SHOWN = 50;
const CUSTOMER_ID = /^[A-Za-z0-9._@:+-]{1,128}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
// 2026-12-09, 2026-12-09 14:30, 2026-12-09T14:30:00Z, ...+01:00
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

// Which CSV column feeds what. Column names are the header row's cells.
export type Mapping = {
  customerId: string;
  timestamp?: string | null; // no column: the time of the import
  idColumn?: string | null; // a column that names each row once, e.g. orderId
  fields: Record<string, string>; // payload field -> column
  extraColumns?: boolean; // other columns as fields (only for open event types)
};

export type FieldInfo = { name: string; kind: string; required: boolean; choices?: string[] };
export type Problem = { row: number; code: string; message: string };
type Planned = { row: number; eventId: string; customerId: string; time: Date; payload: Record<string, unknown> };

export type Plan = {
  eventType: string;
  headers: string[];
  mapping: Mapping;
  fields: FieldInfo[];
  open: boolean; // the event type accepts fields it doesn't list
  total: number;
  ready: Planned[];
  problems: Problem[]; // every problem (the API shows the first ones)
};

// (A plain field, not a constructor parameter property: Node runs this file
// by stripping types, and can't strip that shorthand.)
export class ImportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

// The event type's fields, in a shape the console can show.
function fieldsOf(schema: Record<string, unknown>): FieldInfo[] {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = new Set((schema.required as string[] | undefined) ?? []);
  return Object.entries(props).map(([name, spec]) => ({
    name,
    kind: Array.isArray(spec.enum) ? "choice" : String(spec.type ?? "text"),
    required: required.has(name),
    ...(Array.isArray(spec.enum) ? { choices: spec.enum.map(String) } : {}),
  }));
}

// A first guess, by name: "Order ID" fits orderId, "customer_id" fits the
// customer. People check it on screen before importing.
export function guessMapping(headers: string[], fields: FieldInfo[]): Mapping {
  const find = (...names: string[]) => headers.find((h) => names.includes(squash(h))) ?? "";
  const mapping: Mapping = {
    customerId: find("customerid", "customer", "customernumber", "membernumber", "memberid", "userid", "email"),
    timestamp: find("timestamp", "date", "time", "datetime", "createdat", "occurredat", "orderdate", "happenedat") || null,
    idColumn: null,
    fields: {},
  };
  for (const field of fields) {
    const column = headers.find((h) => squash(h) === squash(field.name));
    if (column && column !== mapping.customerId) mapping.fields[field.name] = column;
  }
  // A field like orderId usually names each row once.
  const idField = Object.keys(mapping.fields).find((name) => /id$/i.test(name));
  if (idField) mapping.idColumn = mapping.fields[idField] ?? null;
  return mapping;
}

// CSV cells are text; the event type says what each field should be.
function convert(spec: Record<string, unknown> | undefined, raw: string): { value?: unknown; problem?: string } {
  const text = raw.trim();
  if (text === "") return {};
  if (!spec) return { value: text };
  if (Array.isArray(spec.enum)) {
    const exact = spec.enum.find((choice) => String(choice) === text);
    const loose = spec.enum.find((choice) => String(choice).toLowerCase() === text.toLowerCase());
    return { value: exact ?? loose ?? text };
  }
  if (spec.type === "integer") return /^-?\d+$/.test(text) ? { value: Number(text) } : { problem: `"${text.slice(0, 40)}" is not a whole number` };
  if (spec.type === "number") return /^-?\d+(\.\d+)?$/.test(text) ? { value: Number(text) } : { problem: `"${text.slice(0, 40)}" is not a number (use a dot for decimals)` };
  if (spec.type === "boolean") {
    if (/^(true|yes|y|1)$/i.test(text)) return { value: true };
    if (/^(false|no|n|0)$/i.test(text)) return { value: false };
    return { problem: `"${text.slice(0, 40)}" is not yes or no` };
  }
  return { value: text };
}

// A time with no zone is read as UTC.
function parseTime(text: string): Date | null {
  const t = text.trim();
  const match = ISO_TIME.exec(t);
  if (!match) return null;
  const withZone = t.length === 10 ? `${t}T00:00:00Z` : match[1] ? t.replace(" ", "T") : `${t.replace(" ", "T")}Z`;
  const date = new Date(withZone);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Sorted keys, so the same payload always gives the same text.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// A UUID made from text (same text, same UUID), marked as version 8, the
// "made by the application" kind.
function uuidFrom(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  const variant = ((parseInt(h[16] ?? "0", 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function planImport(csvText: string, eventType: string, given?: Mapping): Plan {
  const registered = getSchema(eventType);
  if (!registered) throw new ImportError("UNKNOWN_EVENT_TYPE", `no active event type ${eventType} in this sandbox`);
  if (registered.sourceKind !== "any" && registered.sourceKind !== "server") {
    throw new ImportError("SOURCE_KIND_MISMATCH", `${eventType} only accepts events from a ${registered.sourceKind} source`);
  }
  let rows: string[][];
  try {
    rows = parseCsv(csvText);
  } catch (error) {
    throw new ImportError("INVALID_CSV", `the file isn't valid CSV: ${(error as Error).message}`);
  }
  const [headerRow, ...body] = rows;
  if (!headerRow || !body.length) throw new ImportError("EMPTY_CSV", "the file needs a header row and at least one row");
  if (body.length > MAX_ROWS) throw new ImportError("TOO_MANY_ROWS", `at most ${MAX_ROWS.toLocaleString("en")} rows per import (this has ${body.length.toLocaleString("en")})`);
  const headers = headerRow.map((h) => h.trim());
  if (new Set(headers).size !== headers.length) throw new ImportError("DUPLICATE_COLUMNS", "two columns have the same name");

  const schema = registered.payloadSchema;
  const fields = fieldsOf(schema);
  const open = schema.additionalProperties !== false;
  const mapping = given ?? guessMapping(headers, fields);
  const column = (name: string | null | undefined) => (name ? headers.indexOf(name) : -1);
  if (column(mapping.customerId) < 0) throw new ImportError("NO_CUSTOMER_COLUMN", "choose the column that holds the customer ID");
  for (const [field, col] of Object.entries(mapping.fields)) {
    if (column(col) < 0) throw new ImportError("UNKNOWN_COLUMN", `no column called "${col}" (for ${field})`);
    if (!open && !fields.some((f) => f.name === field)) throw new ImportError("UNKNOWN_FIELD", `${eventType} has no field ${field}`);
  }
  if (mapping.timestamp && column(mapping.timestamp) < 0) throw new ImportError("UNKNOWN_COLUMN", `no column called "${mapping.timestamp}"`);
  if (mapping.idColumn && column(mapping.idColumn) < 0) throw new ImportError("UNKNOWN_COLUMN", `no column called "${mapping.idColumn}"`);

  // Other columns, by their header, when the type accepts extra fields.
  const used = new Set([mapping.customerId, mapping.timestamp, ...Object.values(mapping.fields)].filter(Boolean));
  const extras = open && mapping.extraColumns ? headers.filter((h) => !used.has(h) && FIELD_NAME.test(h)) : [];

  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const allowTest = currentSpace().settings.allowTestTraffic;
  const now = new Date();
  const ready: Planned[] = [];
  const problems: Problem[] = [];
  body.forEach((cells, index) => {
    const row = index + 2; // as a spreadsheet numbers it: the header is row 1
    const cell = (col: string) => cells[headers.indexOf(col)] ?? "";
    const refuse = (code: string, message: string) => problems.push({ row, code, message });

    const customerId = cell(mapping.customerId).trim();
    if (!CUSTOMER_ID.test(customerId)) return refuse("INVALID_CUSTOMER_ID", customerId ? "customer ID has characters other than letters, numbers and . _ @ : + -" : "no customer ID");
    if (!allowTest && (customerId.startsWith("TEST-") || customerId.startsWith("PF-9"))) return refuse("TEST_TRAFFIC_BLOCKED", "test IDs (TEST-…) aren't accepted in this workspace");

    let time = now;
    if (mapping.timestamp) {
      const parsed = parseTime(cell(mapping.timestamp));
      if (!parsed) return refuse("INVALID_TIME", `"${cell(mapping.timestamp).slice(0, 40)}" isn't a date like 2026-12-09 or 2026-12-09T14:30:00Z`);
      if (parsed.getTime() > now.getTime() + 86_400_000) return refuse("INVALID_TIME", "the date is in the future");
      time = parsed;
    }

    const payload: Record<string, unknown> = {};
    for (const [field, col] of [...Object.entries(mapping.fields), ...extras.map((h) => [h, h] as [string, string])]) {
      const { value, problem } = convert(props[field], cell(col));
      if (problem) return refuse("INVALID_PAYLOAD", `${field}: ${problem}`);
      if (value !== undefined) payload[field] = value;
    }
    const check = validatePayload(registered, payload);
    if (!check.ok) return refuse("INVALID_PAYLOAD", check.message);

    const rowKey = mapping.idColumn
      ? `id|${cell(mapping.idColumn).trim()}`
      : `row|${customerId}|${mapping.timestamp ? time.toISOString() : ""}|${canonical(payload)}`;
    ready.push({ row, eventId: uuidFrom(`orbit-import|${eventType}|${rowKey}`), customerId, time, payload });
  });
  return { eventType, headers, mapping, fields, open, total: body.length, ready, problems };
}

export type ImportResult = { id: string; total: number; stored: number; duplicates: number; refused: number; problems: Problem[] };

const INSERT_ROWS_SQL = `
  INSERT INTO events (event_id, visitor_id, customer_id, type, payload, client_ts, sent_at, event_time, source_id)
  SELECT u.event_id, NULL, u.customer_id, $4, u.payload::jsonb, u.at, u.at, u.at, 'csv-import'
  FROM unnest($1::uuid[], $2::text[], $3::text[], $5::timestamptz[]) AS u(event_id, customer_id, payload, at)
  ON CONFLICT (event_id) DO NOTHING`;

// Stores the rows that passed, 1,000 per statement. Imported events don't
// start journeys: an import of last year's orders mustn't send everyone an
// "after your order" message. Profiles and audiences catch up as usual.
export async function runImport(plan: Plan, fileName: string, importedBy: string, log: { info: (m: string) => void; error: (m: string) => void }): Promise<ImportResult> {
  let stored = 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (let i = 0; i < plan.ready.length; i += 1000) {
      const chunk = plan.ready.slice(i, i + 1000);
      const result = await client.query(INSERT_ROWS_SQL, [
        chunk.map((r) => r.eventId), chunk.map((r) => r.customerId), chunk.map((r) => JSON.stringify(r.payload)),
        plan.eventType, chunk.map((r) => r.time.toISOString()),
      ]);
      stored += result.rowCount ?? 0;
    }
    const problems = plan.problems.slice(0, MAX_PROBLEMS_SHOWN);
    const saved = await client.query<{ id: string }>(
      `INSERT INTO imports (file_name, event_type, rows_total, stored, duplicates, refused, problems, imported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [fileName.slice(0, 200) || "upload.csv", plan.eventType, plan.total, stored, plan.ready.length - stored, plan.problems.length, JSON.stringify(problems), importedBy],
    );
    await client.query("COMMIT");
    if (stored) scheduleProfileRefresh(log);
    return { id: saved.rows[0]!.id, total: plan.total, stored, duplicates: plan.ready.length - stored, refused: plan.problems.length, problems };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
