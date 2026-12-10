// The schema & source registry: loaded from Postgres (`event_schemas` and
// `sources`) so new apps register event contracts as data rather
// than editing source code. Each payload schema is compiled once with Ajv
// using the exact strict rules (coerceTypes: false, removeAdditional: false).

import { createHash } from "node:crypto";
import { Ajv, type ValidateFunction } from "ajv";
import addFormatsModule from "ajv-formats";
import { currentSpace, pool } from "./db.ts";

export type SourceKind = "web" | "mobile" | "server";
export type RegisteredSource = { id: string; name: string; kind: SourceKind };
export type RegisteredSchema = {
  type: string;
  sourceKind: SourceKind | "any";
  payloadSchema: Record<string, unknown>;
  labelSingular: string;
  labelPlural: string;
  validate: ValidateFunction;
};

// The outer envelope every POST /collect request must satisfy before payload check.
export const eventEnvelopeSchema = {
  type: "object",
  required: ["eventId", "visitorId", "type", "timestamp", "sentAt", "payload"],
  additionalProperties: false,
  properties: {
    eventId: { type: "string", format: "uuid" },
    visitorId: { type: "string", format: "uuid" },
    type: { type: "string", minLength: 1, maxLength: 80 },
    timestamp: { type: "string", format: "date-time" },
    sentAt: { type: "string", format: "date-time" },
    payload: { type: "object" },
  },
} as const;

// The outer envelope every POST /collect/server request must satisfy.
export const serverEventSchema = {
  type: "object",
  required: ["eventId", "customerId", "type", "timestamp", "payload"],
  additionalProperties: false,
  properties: {
    eventId: { type: "string", format: "uuid" },
    customerId: { type: "string", pattern: "^[A-Za-z0-9._@:+-]{1,128}$" },
    type: { type: "string", minLength: 1, maxLength: 80 },
    timestamp: { type: "string", format: "date-time" },
    payload: { type: "object" },
  },
} as const;

// POST /collect/batch: several web or app events in one request. The outer
// shape is checked by the route; each event is checked on its own below, so
// one bad event is refused without losing the rest. sentAt is stamped once
// per attempt for the whole batch (it measures the device's clock).
export const BATCH_MAX_EVENTS = 50;
export const batchSchema = {
  type: "object",
  required: ["sentAt", "events"],
  additionalProperties: false,
  properties: {
    sentAt: { type: "string", format: "date-time" },
    sdk: { type: "string", maxLength: 40 },
    events: { type: "array", minItems: 1, maxItems: BATCH_MAX_EVENTS, items: { type: "object" } },
  },
} as const;

const batchEventSchema = {
  type: "object",
  required: ["eventId", "visitorId", "type", "timestamp", "payload"],
  additionalProperties: false,
  properties: { ...eventEnvelopeSchema.properties },
} as const;

export type CollectedEvent = {
  eventId: string;
  visitorId: string;
  type: string;
  timestamp: string;
  sentAt: string;
  payload: Record<string, unknown>;
};

const addFormats = addFormatsModule as unknown as (ajv: Ajv) => void;
const ajv = new Ajv({ coerceTypes: false, removeAdditional: false, allErrors: false });
addFormats(ajv);

const checkBatchEvent = ajv.compile(batchEventSchema);
// One event from a batch: null if its envelope is fine, else why not.
export function batchEventProblem(event: unknown): string | null {
  if (checkBatchEvent(event)) return null;
  const first = checkBatchEvent.errors?.[0];
  return `${first?.instancePath || "event"} ${first?.message ?? "is not valid"}`.trim();
}

// One registry per sandbox (schema): its event types and its write keys.
type Registry = { schemasByType: Map<string, RegisteredSchema>; sourcesByHash: Map<string, RegisteredSource> };
const registries = new Map<string, Registry>();
const EMPTY: Registry = { schemasByType: new Map(), sourcesByHash: new Map() };

// The registry of the sandbox this request or job is running in.
function registry(): Registry {
  return registries.get(currentSpace().schema) ?? EMPTY;
}

export function hashWriteKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

// Reads the current sandbox's event types and sources (call inside runInSpace).
export async function loadSchemaRegistry(): Promise<void> {
  const [schemaRows, sourceRows] = await Promise.all([
    pool.query<{
      type: string;
      source_kind: SourceKind | "any";
      payload_schema: Record<string, unknown>;
      label_singular: string;
      label_plural: string;
    }>("SELECT type, source_kind, payload_schema, label_singular, label_plural FROM event_schemas WHERE active"),
    pool.query<{ id: string; name: string; kind: SourceKind; write_key_hash: string }>(
      "SELECT id, name, kind, write_key_hash FROM sources WHERE active",
    ),
  ]);

  const nextSchemas = new Map<string, RegisteredSchema>();
  for (const row of schemaRows.rows) {
    nextSchemas.set(row.type, {
      type: row.type,
      sourceKind: row.source_kind,
      payloadSchema: row.payload_schema,
      labelSingular: row.label_singular,
      labelPlural: row.label_plural,
      validate: ajv.compile(row.payload_schema),
    });
  }
  const nextSources = new Map<string, RegisteredSource>();
  for (const row of sourceRows.rows) {
    nextSources.set(row.write_key_hash, { id: row.id, name: row.name, kind: row.kind });
  }
  registries.set(currentSpace().schema, { schemasByType: nextSchemas, sourcesByHash: nextSources });
}

// A payload schema someone wrote (the event-type builder, the API): null if
// it compiles, else what's wrong. Checked before saving, because one schema
// that doesn't compile would stop the whole sandbox's list from reloading.
export function payloadSchemaProblem(schema: unknown): string | null {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return "the payload schema must be a JSON object";
  try {
    ajv.compile(schema as Record<string, unknown>);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// Forgets a sandbox that no longer exists.
export function dropRegistry(schema: string): void {
  registries.delete(schema);
}

// A write key's source in one particular sandbox (used to find the sandbox).
export function findSourceInSchema(schema: string, rawKey: string): RegisteredSource | null {
  return registries.get(schema)?.sourcesByHash.get(hashWriteKey(rawKey.trim())) ?? null;
}

export function getSchema(type: string): RegisteredSchema | undefined {
  return registry().schemasByType.get(type);
}

export function activeEventTypes(): string[] {
  return [...registry().schemasByType.keys()];
}

export function listSchemas(): RegisteredSchema[] {
  return [...registry().schemasByType.values()];
}

export function eventLabel(type: string): [string, string] {
  const s = registry().schemasByType.get(type);
  return s ? [s.labelSingular, s.labelPlural] : [type, type];
}

// The source this key names, in the current sandbox only: a key from another
// workspace is simply unknown here.
export function authenticateSource(rawKey: string | undefined): RegisteredSource | null {
  if (!rawKey) return null;
  return registry().sourcesByHash.get(hashWriteKey(rawKey.trim())) ?? null;
}

export function validatePayload(
  schema: RegisteredSchema,
  payload: Record<string, unknown>,
): { ok: true } | { ok: false; message: string } {
  if (schema.validate(payload)) return { ok: true };
  const err = schema.validate.errors?.[0];
  const where = err?.instancePath ? `payload${err.instancePath}` : "payload";
  return { ok: false, message: `${where} ${err?.message ?? "is invalid"}` };
}
