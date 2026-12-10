// CSV imports from the console: a dry run first, then the import, and a
// history. The CSV travels as text inside JSON (up to 5 MB).

import type { FastifyInstance, FastifyReply } from "fastify";
import { pool } from "../db.ts";
import { ImportError, MAX_PROBLEMS_SHOWN, planImport, runImport, type Mapping } from "../imports.ts";

const MAX_CSV_BYTES = 5 * 1024 * 1024;
type Body = { csv?: unknown; eventType?: unknown; mapping?: unknown; fileName?: unknown };

function readBody(body: Body | undefined): { csv: string; eventType: string; mapping?: Mapping; fileName: string } {
  const b = body ?? {};
  if (typeof b.csv !== "string" || !b.csv) throw new ImportError("NO_FILE", "choose a CSV file");
  if (Buffer.byteLength(b.csv) > MAX_CSV_BYTES) throw new ImportError("FILE_TOO_LARGE", "a file can be up to 5 MB; split bigger ones");
  if (typeof b.eventType !== "string" || !b.eventType) throw new ImportError("NO_EVENT_TYPE", "choose what each row is (an event type)");
  let mapping: Mapping | undefined;
  if (b.mapping !== undefined && b.mapping !== null) {
    const m = b.mapping as Record<string, unknown>;
    const fields = m.fields && typeof m.fields === "object" ? (m.fields as Record<string, unknown>) : {};
    if (typeof m.customerId !== "string" || Object.values(fields).some((v) => typeof v !== "string")) {
      throw new ImportError("INVALID_MAPPING", "the column choices are incomplete");
    }
    mapping = {
      customerId: m.customerId,
      timestamp: typeof m.timestamp === "string" && m.timestamp ? m.timestamp : null,
      idColumn: typeof m.idColumn === "string" && m.idColumn ? m.idColumn : null,
      fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v)) as Record<string, string>,
      extraColumns: m.extraColumns === true,
    };
  }
  const fileName = typeof b.fileName === "string" ? b.fileName : "upload.csv";
  return { csv: b.csv, eventType: b.eventType, mapping, fileName };
}

function refuse(reply: FastifyReply, error: unknown) {
  if (error instanceof ImportError) return reply.code(400).send({ error: { code: error.code, message: error.message } });
  throw error;
}

export async function importsRoutes(app: FastifyInstance): Promise<void> {
  const options = { bodyLimit: 6 * 1024 * 1024 };

  // The dry run: what would be stored and what refused, row by row. Nothing
  // is stored. Without a mapping, it guesses one from the column names.
  app.post<{ Body: Body }>("/api/imports/preview", options, async (request, reply) => {
    try {
      const input = readBody(request.body);
      const plan = planImport(input.csv, input.eventType, input.mapping);
      return {
        eventType: plan.eventType, headers: plan.headers, mapping: plan.mapping, fields: plan.fields, open: plan.open,
        total: plan.total, ready: plan.ready.length, refused: plan.problems.length,
        problems: plan.problems.slice(0, MAX_PROBLEMS_SHOWN),
        sample: plan.ready.slice(0, 5).map((r) => ({ row: r.row, customerId: r.customerId, time: r.time.toISOString(), payload: r.payload })),
      };
    } catch (error) {
      return refuse(reply, error);
    }
  });

  // The import: the same plan, then the rows that passed are stored.
  app.post<{ Body: Body }>("/api/imports", options, async (request, reply) => {
    try {
      const input = readBody(request.body);
      if (!input.mapping) throw new ImportError("INVALID_MAPPING", "check the columns with a dry run first");
      const plan = planImport(input.csv, input.eventType, input.mapping);
      const result = await runImport(plan, input.fileName, request.who?.login ?? "local", request.log);
      return reply.code(201).send(result);
    } catch (error) {
      return refuse(reply, error);
    }
  });

  app.get("/api/imports", async () => {
    const result = await pool.query(
      `SELECT id, file_name AS "fileName", event_type AS "eventType", rows_total AS total, stored, duplicates,
              refused, problems, imported_by AS "importedBy", created_at AS "createdAt"
         FROM imports ORDER BY created_at DESC LIMIT 30`,
    );
    return { imports: result.rows };
  });
}
