// Destinations from the console, and an audience as a CSV file.
// Sending people's data out of orbit experience is for workspace owners (and admins):
// creating a destination, changing its address or what it receives, and
// linking audiences. Editors can see, test and pause.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { currentSpace, pool } from "../db.ts";
import { toCsv } from "../csv.ts";
import { destinationUrlProblem, linkAudience, newSecret, sendTest } from "../destinations.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTRIBUTE = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
const bad = (reply: FastifyReply, code: string, message: string, status = 400) => reply.code(status).send({ error: { code, message } });

function ownersOnly(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.role === "owner" || request.role === "admin") return false;
  bad(reply, "OWNERS_ONLY", "sending people's data out of orbit experience is set up by workspace owners", 403);
  return true;
}

function readAttributes(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20 || value.some((a) => typeof a !== "string" || !ATTRIBUTE.test(a))) return null;
  return [...new Set(value as string[])];
}

const LIST_SQL = `
  SELECT d.id, d.name, d.kind, d.url, d.attributes, d.active, d.failures, d.next_attempt_at AS "nextAttemptAt", d.created_at AS "createdAt",
         (SELECT count(*)::int FROM destination_queue q WHERE q.destination_id = d.id) AS waiting,
         COALESCE((SELECT json_agg(json_build_object('id', s.id, 'name', s.name,
                    'size', (SELECT count(*)::int FROM segment_members m WHERE m.segment_id = s.id AND m.exited_at IS NULL AND ($1 OR NOT m.is_test)))
                    ORDER BY s.name)
                     FROM destination_audiences da JOIN segments s ON s.id = da.segment_id WHERE da.destination_id = d.id), '[]') AS audiences,
         (SELECT json_build_object('ok', x.ok, 'status', x.http_status, 'error', x.error, 'at', x.created_at, 'changes', x.changes, 'kind', x.kind)
            FROM destination_deliveries x WHERE x.destination_id = d.id ORDER BY x.created_at DESC LIMIT 1) AS "lastDelivery"
    FROM destinations d ORDER BY d.name`;

export async function destinationsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/destinations", async () => {
    const [list, attributes, segments] = await Promise.all([
      pool.query(LIST_SQL, [currentSpace().settings.allowTestTraffic]),
      pool.query<{ key: string }>("SELECT DISTINCT jsonb_object_keys(attributes) AS key FROM profiles ORDER BY 1 LIMIT 200"),
      pool.query("SELECT id, name FROM segments ORDER BY name"),
    ]);
    return { destinations: list.rows, knownAttributes: attributes.rows.map((r) => r.key), audiences: segments.rows };
  });

  // The signing secret is in the answer once, and never again.
  app.post<{ Body: { name?: unknown; url?: unknown; attributes?: unknown } }>("/api/destinations", async (request, reply) => {
    if (ownersOnly(request, reply)) return;
    const b = request.body ?? {};
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80) return bad(reply, "INVALID_NAME", "give it a name (up to 80 characters)");
    if (typeof b.url !== "string" || b.url.length > 500) return bad(reply, "INVALID_URL", "give the address to send to");
    const problem = await destinationUrlProblem(b.url.trim());
    if (problem) return bad(reply, "INVALID_URL", problem);
    const attributes = readAttributes(b.attributes);
    if (!attributes) return bad(reply, "INVALID_ATTRIBUTES", "attributes are up to 20 names like loyaltyTier");
    const secret = newSecret();
    try {
      const created = await pool.query<{ id: string }>(
        "INSERT INTO destinations (name, url, secret, attributes) VALUES ($1, $2, $3, $4) RETURNING id",
        [b.name.trim(), b.url.trim(), secret, attributes],
      );
      return reply.code(201).send({ id: created.rows[0]!.id, secret });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") return bad(reply, "NAME_TAKEN", "a destination with that name exists", 409);
      throw error;
    }
  });

  app.patch<{ Params: { id: string }; Body: { name?: unknown; url?: unknown; attributes?: unknown; active?: unknown } }>("/api/destinations/:id", async (request, reply) => {
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such destination", 404);
    const b = request.body ?? {};
    const changesWhatIsSent = b.url !== undefined || b.attributes !== undefined || b.name !== undefined;
    if (changesWhatIsSent && ownersOnly(request, reply)) return;
    if (b.url !== undefined) {
      if (typeof b.url !== "string") return bad(reply, "INVALID_URL", "give the address to send to");
      const problem = await destinationUrlProblem(b.url.trim());
      if (problem) return bad(reply, "INVALID_URL", problem);
    }
    const attributes = b.attributes === undefined ? undefined : readAttributes(b.attributes);
    if (attributes === null) return bad(reply, "INVALID_ATTRIBUTES", "attributes are up to 20 names like loyaltyTier");
    if (b.active !== undefined && typeof b.active !== "boolean") return bad(reply, "INVALID_ACTIVE", "active is true or false");
    if (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80)) return bad(reply, "INVALID_NAME", "give it a name (up to 80 characters)");
    // Switching on again tries straight away.
    const updated = await pool.query(
      `UPDATE destinations SET name = COALESCE($2, name), url = COALESCE($3, url), attributes = COALESCE($4, attributes),
              active = COALESCE($5, active), next_attempt_at = CASE WHEN $5 THEN NULL ELSE next_attempt_at END,
              failures = CASE WHEN $5 THEN 0 ELSE failures END
        WHERE id = $1`,
      [request.params.id, typeof b.name === "string" ? b.name.trim() : null, typeof b.url === "string" ? b.url.trim() : null, attributes ?? null, b.active ?? null],
    );
    if (!updated.rowCount) return bad(reply, "NOT_FOUND", "no such destination", 404);
    return { ok: true };
  });

  // A new secret; the old one stops signing at once.
  app.post<{ Params: { id: string } }>("/api/destinations/:id/secret", async (request, reply) => {
    if (ownersOnly(request, reply)) return;
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such destination", 404);
    const secret = newSecret();
    const updated = await pool.query("UPDATE destinations SET secret = $2 WHERE id = $1", [request.params.id, secret]);
    if (!updated.rowCount) return bad(reply, "NOT_FOUND", "no such destination", 404);
    return { id: request.params.id, secret };
  });

  app.delete<{ Params: { id: string } }>("/api/destinations/:id", async (request, reply) => {
    if (ownersOnly(request, reply)) return;
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such destination", 404);
    const deleted = await pool.query("DELETE FROM destinations WHERE id = $1", [request.params.id]);
    if (!deleted.rowCount) return bad(reply, "NOT_FOUND", "no such destination", 404);
    return { ok: true };
  });

  // Linking sends everyone already in the audience as "entered".
  app.post<{ Params: { id: string }; Body: { segmentId?: unknown } }>("/api/destinations/:id/audiences", async (request, reply) => {
    if (ownersOnly(request, reply)) return;
    const segmentId = request.body?.segmentId;
    if (!UUID.test(request.params.id) || typeof segmentId !== "string" || !UUID.test(segmentId)) return bad(reply, "NOT_FOUND", "no such destination or audience", 404);
    const exists = await pool.query(
      "SELECT 1 FROM destinations d, segments s WHERE d.id = $1 AND s.id = $2",
      [request.params.id, segmentId],
    );
    if (!exists.rowCount) return bad(reply, "NOT_FOUND", "no such destination or audience", 404);
    const queued = await linkAudience(request.params.id, segmentId);
    return reply.code(201).send({ queued });
  });

  // Unlinking stops updates; changes still waiting for it are dropped.
  app.delete<{ Params: { id: string; segmentId: string } }>("/api/destinations/:id/audiences/:segmentId", async (request, reply) => {
    if (ownersOnly(request, reply)) return;
    if (!UUID.test(request.params.id) || !UUID.test(request.params.segmentId)) return bad(reply, "NOT_FOUND", "no such link", 404);
    await pool.query("DELETE FROM destination_queue WHERE destination_id = $1 AND segment_id = $2", [request.params.id, request.params.segmentId]);
    const deleted = await pool.query("DELETE FROM destination_audiences WHERE destination_id = $1 AND segment_id = $2", [request.params.id, request.params.segmentId]);
    if (!deleted.rowCount) return bad(reply, "NOT_FOUND", "no such link", 404);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/destinations/:id/test", async (request, reply) => {
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such destination", 404);
    const sent = await sendTest(request.params.id);
    if (!sent) return bad(reply, "NOT_FOUND", "no such destination", 404);
    return sent;
  });

  app.get<{ Params: { id: string } }>("/api/destinations/:id/deliveries", async (request, reply) => {
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such destination", 404);
    const result = await pool.query(
      `SELECT kind, changes, ok, http_status AS status, error, duration_ms AS ms, created_at AS at
         FROM destination_deliveries WHERE destination_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [request.params.id],
    );
    return { deliveries: result.rows };
  });

  // Everyone in an audience now, as a spreadsheet. A bulk copy of personal
  // data, so not for viewers, and written to the audit log (audit.ts).
  app.get<{ Params: { id: string } }>("/api/segments/:id/members.csv", async (request, reply) => {
    if (request.role === "viewer") return bad(reply, "VIEW_ONLY", "exporting people is for editors and owners", 403);
    if (!UUID.test(request.params.id)) return bad(reply, "NOT_FOUND", "no such audience", 404);
    const segment = await pool.query<{ name: string }>("SELECT name FROM segments WHERE id = $1", [request.params.id]);
    if (!segment.rows[0]) return bad(reply, "NOT_FOUND", "no such audience", 404);
    const members = await pool.query<{ person_id: string; customer_id: string | null; entered_at: Date; first_seen: Date | null; last_seen: Date | null; attributes: Record<string, unknown> | null }>(
      `SELECT m.person_id, p.member_number AS customer_id, m.entered_at, p.first_seen, p.last_seen, p.attributes
         FROM segment_members m LEFT JOIN profiles p ON p.person_id = m.person_id
        WHERE m.segment_id = $1 AND m.exited_at IS NULL AND ($2 OR NOT m.is_test)
        ORDER BY m.entered_at`,
      [request.params.id, currentSpace().settings.allowTestTraffic],
    );
    const keys = [...new Set(members.rows.flatMap((r) => Object.keys(r.attributes ?? {})))].sort();
    const rows: unknown[][] = [["personId", "customerId", "inAudienceSince", "firstSeen", "lastSeen", ...keys]];
    for (const r of members.rows) {
      rows.push([r.person_id, r.customer_id, r.entered_at.toISOString(), r.first_seen?.toISOString(), r.last_seen?.toISOString(), ...keys.map((k) => r.attributes?.[k])]);
    }
    const fileName = `${segment.rows[0].name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "audience"}.csv`;
    return reply
      .type("text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="${fileName}"`)
      .header("Cache-Control", "no-store")
      .send(toCsv(rows));
  });
}
