// Setting up a workspace sandbox from the console:
//   GET  /api/packs              the template packs (packs/*.json), what each
//                                would add, and what's already here
//   POST /api/packs/:name/apply  apply one to this sandbox (owners and admins)
//   GET  /api/setup              how far setup has got: sources, first events,
//                                event types, audiences, offers, journeys
// Adobe equivalent: industry templates / use-case playbooks, and the
// "get started" checklist.

import type { FastifyInstance } from "fastify";
import { currentSpace, pool } from "../db.ts";
import { applyPack, listPacks, readPack, type Pack } from "../packs.ts";
import { originsFor } from "../spaces.ts";

function contents(pack: Pack) {
  return {
    eventTypes: (pack.schemas ?? []).map((s) => s.type),
    audiences: (pack.segments ?? []).map((s) => s.name),
    spots: (pack.placements ?? []).map((p) => p.key),
    offers: (pack.offers ?? []).map((o) => o.name),
    journeys: (pack.journeys ?? []).map((j) => j.name),
  };
}

export async function setupRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/packs", async () => {
    const [types, segments, offers, journeys] = await Promise.all([
      pool.query<{ type: string }>("SELECT type FROM event_schemas"),
      pool.query<{ name: string }>("SELECT name FROM segments"),
      pool.query<{ name: string }>("SELECT name FROM offers"),
      pool.query<{ name: string }>("SELECT name FROM journeys"),
    ]);
    const have = {
      eventTypes: new Set(types.rows.map((r) => r.type)),
      audiences: new Set(segments.rows.map((r) => r.name)),
      offers: new Set(offers.rows.map((r) => r.name)),
      journeys: new Set(journeys.rows.map((r) => r.name)),
    };
    return {
      packs: (await listPacks()).map(({ name, pack }) => {
        const c = contents(pack);
        return {
          name, title: pack.title ?? name, description: pack.description ?? "", ...c,
          alreadyHere: {
            eventTypes: c.eventTypes.filter((t) => have.eventTypes.has(t)).length,
            audiences: c.audiences.filter((n) => have.audiences.has(n)).length,
            offers: c.offers.filter((n) => have.offers.has(n)).length,
            journeys: c.journeys.filter((n) => have.journeys.has(n)).length,
          },
        };
      }),
    };
  });

  app.post<{ Params: { name: string } }>("/api/packs/:name/apply", async (request, reply) => {
    if (request.role !== "owner" && request.role !== "admin") {
      return reply.code(403).send({ error: { code: "OWNERS_ONLY", message: "applying a template changes a lot at once, so it's for workspace owners" } });
    }
    const pack = await readPack(request.params.name);
    if (!pack) return reply.code(404).send({ error: { code: "PACK_NOT_FOUND", message: "no such template" } });
    try {
      return await applyPack(pack);
    } catch (error) {
      return reply.code(400).send({ error: { code: "PACK_FAILED", message: error instanceof Error ? error.message : String(error) } });
    }
  });

  app.get("/api/setup", async () => {
    const space = currentSpace();
    const row = (await pool.query<Record<string, number>>(`
      SELECT
        (SELECT count(*) FROM sources WHERE active)::int AS sources,
        (SELECT count(DISTINCT source_id) FROM events WHERE source_id IS NOT NULL)::int AS "sourcesSending",
        (SELECT count(*) FROM events)::int AS events,
        (SELECT count(*) FROM events WHERE ts > now() - interval '24 hours')::int AS "events24h",
        (SELECT count(*) FROM events_rejected WHERE received_at > now() - interval '24 hours')::int AS "rejected24h",
        (SELECT count(*) FROM event_schemas WHERE active)::int AS "eventTypes",
        (SELECT count(*) FROM profiles)::int AS profiles,
        (SELECT count(*) FROM segments)::int AS audiences,
        (SELECT count(*) FROM offers WHERE active)::int AS "liveOffers",
        (SELECT count(*) FROM journeys WHERE status = 'live')::int AS "liveJourneys",
        (SELECT count(*) FROM journeys)::int AS journeys`)).rows[0]!;
    return {
      workspace: space.workspaceName,
      sandbox: space.sandbox,
      websites: originsFor(space),
      ...row,
    };
  });
}
