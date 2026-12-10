// GET/POST /api/schemas and /api/sources: manage event contracts and source
// write keys dynamically from Postgres without editing orbit experience's code.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { randomBytes } from "node:crypto";
import { eventEnvelopeSchema, hashWriteKey, listSchemas, loadSchemaRegistry, payloadSchemaProblem, serverEventSchema, type SourceKind } from "../schemas.ts";

type SchemaBody = {
  type: string;
  sourceKind?: SourceKind | "any";
  payloadSchema: Record<string, unknown>;
  labelSingular: string;
  labelPlural: string;
  active?: boolean;
};

type SourceBody = {
  id: string;
  name: string;
  kind: SourceKind;
  writeKey: string;
  active?: boolean;
};

export async function schemasRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/schemas", async () => {
    const statsRes = await pool.query<{ type: string; count: number; lastSeen: Date | null }>(
      `SELECT type, COUNT(*)::int AS count, MAX(event_time) AS "lastSeen"
       FROM events
       GROUP BY type`,
    );
    const statsByType = new Map(statsRes.rows.map((r) => [r.type, r]));
    const schemas = listSchemas()
      .map((s) => {
        const st = statsByType.get(s.type);
        return {
          type: s.type,
          sourceKind: s.sourceKind,
          labelSingular: s.labelSingular,
          labelPlural: s.labelPlural,
          payloadSchema: s.payloadSchema,
          eventCount: st?.count ?? 0,
          lastSeen: st?.lastSeen ? st.lastSeen.toISOString() : null,
        };
      })
      .sort((a, b) => b.eventCount - a.eventCount || a.type.localeCompare(b.type));
    return {
      eventTypes: schemas.map((s) => s.type),
      envelopes: {
        client: eventEnvelopeSchema,
        server: serverEventSchema,
      },
      validation: {
        engine: "Ajv (JSON Schema Draft-07)",
        coerceTypes: false,
        removeAdditional: false,
        maxBodyBytes: 16 * 1024,
      },
      schemas,
    };
  });

  app.post<{ Body: SchemaBody }>(
    "/api/schemas",
    {
      schema: {
        body: {
          type: "object",
          required: ["type", "payloadSchema", "labelSingular", "labelPlural"],
          additionalProperties: false,
          properties: {
            type: { type: "string", pattern: "^[a-z0-9._-]{1,80}$" },
            sourceKind: { enum: ["web", "mobile", "server", "any"] },
            payloadSchema: { type: "object" },
            labelSingular: { type: "string", minLength: 1, maxLength: 60 },
            labelPlural: { type: "string", minLength: 1, maxLength: 60 },
            active: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const b = request.body;
      const problem = payloadSchemaProblem(b.payloadSchema);
      if (problem) return reply.code(400).send({ error: { code: "INVALID_SCHEMA", message: `the payload schema doesn't work: ${problem}` } });
      await pool.query(
        `INSERT INTO event_schemas (type, source_kind, payload_schema, label_singular, label_plural, active)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (type) DO UPDATE SET
           source_kind = EXCLUDED.source_kind,
           payload_schema = EXCLUDED.payload_schema,
           label_singular = EXCLUDED.label_singular,
           label_plural = EXCLUDED.label_plural,
           active = EXCLUDED.active`,
        [b.type, b.sourceKind ?? "any", b.payloadSchema, b.labelSingular, b.labelPlural, b.active ?? true],
      );
      await loadSchemaRegistry();
      return reply.code(201).send({ type: b.type });
    },
  );

  app.get("/api/sources", async () => {
    const res = await pool.query(
      `SELECT s.id, s.name, s.kind, s.active,
              s.created_at AS "createdAt",
              COALESCE(e.event_count, 0)::int AS "eventCount",
              e.last_seen AS "lastSeen"
       FROM sources s
       LEFT JOIN (
         SELECT source_id, COUNT(*)::int AS event_count, MAX(event_time) AS last_seen
         FROM events
         WHERE source_id IS NOT NULL
         GROUP BY source_id
       ) e ON e.source_id = s.id
       ORDER BY s.id`,
    );
    return { sources: res.rows };
  });

  app.post<{ Body: SourceBody }>(
    "/api/sources",
    {
      schema: {
        body: {
          type: "object",
          required: ["id", "name", "kind", "writeKey"],
          additionalProperties: false,
          properties: {
            id: { type: "string", pattern: "^[a-z0-9-]{2,40}$" },
            name: { type: "string", minLength: 1, maxLength: 80 },
            kind: { enum: ["web", "mobile", "server"] },
            writeKey: { type: "string", minLength: 8, maxLength: 128 },
            active: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const b = request.body;
      await pool.query(
        `INSERT INTO sources (id, name, kind, write_key_hash, active)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           kind = EXCLUDED.kind,
           write_key_hash = EXCLUDED.write_key_hash,
           active = EXCLUDED.active`,
        [b.id, b.name, b.kind, hashWriteKey(b.writeKey), b.active ?? true],
      );
      await loadSchemaRegistry();
      return reply.code(201).send({ id: b.id, name: b.name, kind: b.kind });
    },
  );

  // ---------- Sources made from the console (Connect page) ----------
  // The server makes the key, shows it once, and keeps only its hash.

  const newKey = (kind: string) => `orb_${kind}_${randomBytes(18).toString("base64url")}`;
  const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "source";

  app.post<{ Body: { name?: unknown; kind?: unknown } }>("/api/sources/new", async (request, reply) => {
    const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
    const kind = request.body?.kind;
    if (!name || name.length > 80) return reply.code(400).send({ error: { code: "INVALID_SOURCE", message: "give the source a name (up to 80 characters)" } });
    if (kind !== "web" && kind !== "mobile" && kind !== "server") return reply.code(400).send({ error: { code: "INVALID_SOURCE", message: "kind is web, mobile or server" } });
    const id = `${slugOf(name)}-${randomBytes(2).toString("hex")}`;
    const key = newKey(kind);
    await pool.query("INSERT INTO sources (id, name, kind, write_key_hash, active) VALUES ($1, $2, $3, $4, true)", [id, name, kind, hashWriteKey(key)]);
    await loadSchemaRegistry();
    return reply.code(201).send({ id, name, kind, key });
  });

  // A new key; the old one stops working at once (if it leaked, say).
  app.post<{ Params: { id: string } }>("/api/sources/:id/rotate", async (request, reply) => {
    const found = await pool.query<{ kind: string }>("SELECT kind FROM sources WHERE id = $1", [request.params.id]);
    if (!found.rows[0]) return reply.code(404).send({ error: { code: "SOURCE_NOT_FOUND", message: "no such source" } });
    // The built-in imports source has no key on purpose: nothing sends to it.
    if (request.params.id === "csv-import") return reply.code(400).send({ error: { code: "BUILT_IN_SOURCE", message: "CSV imports has no key; it only stores imported files" } });
    const key = newKey(found.rows[0].kind);
    await pool.query("UPDATE sources SET write_key_hash = $2 WHERE id = $1", [request.params.id, hashWriteKey(key)]);
    await loadSchemaRegistry();
    return { id: request.params.id, key };
  });

  // Rename, or switch off (an off key is refused like an unknown one).
  app.patch<{ Params: { id: string }; Body: { name?: unknown; active?: unknown } }>("/api/sources/:id", async (request, reply) => {
    const b = request.body ?? {};
    if (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80)) {
      return reply.code(400).send({ error: { code: "INVALID_SOURCE", message: "a name is 1 to 80 characters" } });
    }
    if (b.active !== undefined && typeof b.active !== "boolean") return reply.code(400).send({ error: { code: "INVALID_SOURCE", message: "active is true or false" } });
    const res = await pool.query(
      "UPDATE sources SET name = COALESCE($2, name), active = COALESCE($3, active) WHERE id = $1",
      [request.params.id, typeof b.name === "string" ? b.name.trim() : null, typeof b.active === "boolean" ? b.active : null],
    );
    if (!res.rowCount) return reply.code(404).send({ error: { code: "SOURCE_NOT_FOUND", message: "no such source" } });
    await loadSchemaRegistry();
    return { id: request.params.id };
  });

  // Is this source sending? Its counts, latest events and latest refusals:
  // the "waiting for your first event" check.
  app.get<{ Params: { id: string } }>("/api/sources/:id/status", async (request, reply) => {
    const found = await pool.query("SELECT id, name, kind, active FROM sources WHERE id = $1", [request.params.id]);
    if (!found.rows[0]) return reply.code(404).send({ error: { code: "SOURCE_NOT_FOUND", message: "no such source" } });
    const [counts, latest, refused] = await Promise.all([
      pool.query<{ total: number; last_hour: number; last_seen: Date | null }>(
        `SELECT count(*)::int AS total, (count(*) FILTER (WHERE event_time > now() - interval '1 hour'))::int AS last_hour, max(event_time) AS last_seen
         FROM events WHERE source_id = $1`, [request.params.id]),
      pool.query(`SELECT type, event_time AS "at" FROM events WHERE source_id = $1 ORDER BY ts DESC LIMIT 6`, [request.params.id]),
      pool.query(`SELECT reason_code AS "code", reason, received_at AS "at" FROM events_rejected WHERE source_id = $1 ORDER BY received_at DESC LIMIT 6`, [request.params.id]),
    ]);
    const c = counts.rows[0]!;
    return { source: found.rows[0], total: c.total, lastHour: c.last_hour, lastSeen: c.last_seen, latest: latest.rows, rejected: refused.rows };
  });
}
