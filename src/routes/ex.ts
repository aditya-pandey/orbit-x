// The EX APIs behind Today, Journeys, Friction and Trust.
//   GET  /api/ex/index          the score, the measures behind it, journeys and tasks
//   GET  /api/ex/journeys/:id   one journey and its tasks
//   GET  /api/ex/friction       opportunities, best first
//   GET  /api/ex/pulse          when and where work happens
//   GET  /api/ex/traffic        people, visits, views and screens (src/ex/traffic.ts)
//   GET  /api/ex/profiles       how each group fares (dates only)
//   GET  /api/ex/graph, /api/ex/signals   presets only: ?days=7, 28 or 84
//   The first five take dates (?days=28, or ?from=&to=), and the first four
//   any mix of filters: location, persona, shift, grade, language, channel.
//   GET  /api/ex/fixes       what is being fixed, before and after
//   POST /api/ex/fixes       start one: { task, dimension, how }
//   POST /api/ex/fixes/:id/end, DELETE /api/ex/fixes/:id
//   GET  /api/ex/method      the published method, in full
//   GET  /api/ex/method/versions   every version, newest first
//   POST /api/ex/method      publish a console edit: { method, base, note } (owners)
//   POST /api/ex/method/restore    make an earlier version live: { version } (owners)
//   GET  /api/ex/unmapped    tasks apps send that no journey lists: ?days=28
//   GET  /api/ex/trust       privacy rules in force, data readiness, erasures
//   POST /api/ex/erase       delete everything held about one employee
//   GET  /api/ex/explore     build-your-own table: ?rows=&split=&metrics=&where= (Explore)
//   GET/POST /api/ex/segments, DELETE /api/ex/segments/:id   saved Explore filters
//   GET/POST /api/ex/views, DELETE /api/ex/views/:id         saved Explore views (Adobe: projects)
//   People (only with profile access; every request is in the audit log):
//   GET  /api/ex/people              recently active people, by pseudonym
//   POST /api/ex/people/find         { employeeId } -> { id }, the pseudonym
//   GET  /api/ex/people/:id          one profile
// Combining filters can narrow a group until it describes someone, so any
// view that would do that comes back hidden (singlesOut in src/ex/scope.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { currentSpace, pool } from "../db.ts";
import { liveMethod, methodVersions, publishEdit, restoreVersion, unmappedTasks, type Method } from "../ex/method.ts";
import { frictionReport, indexReport, journeyReport, readinessReport } from "../ex/report.ts";
import { readScope } from "../ex/scope.ts";
import { endFix, fixesReport, fixProblem, removeFix, startFix } from "../ex/fixes.ts";
import { graphReport, profilesReport, pulseReport, signalsReport } from "../ex/insight.ts";
import { trafficReport } from "../ex/traffic.ts";
import { groupsOnly, MIN_PEOPLE } from "../ex/guard.ts";
import { forgetPerson } from "../privacy.ts";
import { askProblem, exploreReport, type Ask, type Rule } from "../ex/explore.ts";
import { findPerson, listPeople, personProfile } from "../ex/people.ts";
import { isPseudonym, pseudonym } from "../identity.ts";
import { mayOpenProfiles } from "../users.ts";

type Query = Record<string, string | undefined>;

function refuse(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}
const noMethod = (reply: FastifyReply) =>
  refuse(reply, 409, "NO_METHOD", "this workspace has no scoring method yet: npm run ex -- method methods/msil.json --space <workspace>/<sandbox>");


export async function exRoutes(app: FastifyInstance): Promise<void> {
  const scopeOf = (query: Query) => readScope(query, currentSpace().settings.timeZone);
  for (const [path, report] of [
    ["/api/ex/index", indexReport], ["/api/ex/friction", frictionReport], ["/api/ex/pulse", pulseReport], ["/api/ex/traffic", trafficReport],
    ["/api/ex/profiles", profilesReport], ["/api/ex/graph", graphReport], ["/api/ex/signals", signalsReport],
  ] as const) {
    app.get<{ Querystring: Query }>(path, async (request, reply) => {
      const scope = scopeOf(request.query);
      if ("problem" in scope) return refuse(reply, 400, scope.code, scope.problem);
      return (await report(scope)) ?? noMethod(reply);
    });
  }

  app.get<{ Params: { id: string }; Querystring: Query }>("/api/ex/journeys/:id", async (request, reply) => {
    const scope = scopeOf(request.query);
    if ("problem" in scope) return refuse(reply, 400, scope.code, scope.problem);
    const report = await journeyReport(request.params.id, scope);
    if (report === null) return noMethod(reply);
    return report ?? refuse(reply, 404, "JOURNEY_NOT_FOUND", `no journey called ${request.params.id}`);
  });

  app.get("/api/ex/fixes", async (_request, reply) => (await fixesReport()) ?? noMethod(reply));
  app.post<{ Body: { task?: unknown; dimension?: unknown; how?: unknown } }>("/api/ex/fixes", async (request, reply) => {
    const body = request.body ?? {};
    const problem = await fixProblem(body);
    if (problem) return refuse(reply, 400, "INVALID_FIX", problem);
    const { fix, created } = await startFix(body.task as string, body.dimension as string, body.how as string);
    return reply.code(created ? 201 : 200).send({ fix });
  });
  const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  app.post<{ Params: { id: string } }>("/api/ex/fixes/:id/end", async (request, reply) =>
    (UUID.test(request.params.id) && await endFix(request.params.id)) ? { ended: true } : refuse(reply, 404, "FIX_NOT_FOUND", "no open fix with that id"));
  app.delete<{ Params: { id: string } }>("/api/ex/fixes/:id", async (request, reply) =>
    (UUID.test(request.params.id) && await removeFix(request.params.id)) ? reply.code(204).send() : refuse(reply, 404, "FIX_NOT_FOUND", "no fix with that id"));

  app.get("/api/ex/method", async (_request, reply) => (await liveMethod()) ?? noMethod(reply));

  // Changing the method changes every score, so only owners may. Every
  // publish and restore also lands in the audit log (src/audit.ts), which
  // is where "who changed it" lives.
  const owner = (request: FastifyRequest) => request.role === "admin" || request.role === "owner";
  const ownersOnly = (reply: FastifyReply) => refuse(reply, 403, "OWNER_ONLY", "only a workspace owner can change the method");
  app.get("/api/ex/method/versions", async (request) => ({ versions: await methodVersions(), canEdit: owner(request) }));
  app.post<{ Body: { method?: unknown; base?: unknown; note?: unknown } }>("/api/ex/method", async (request, reply) => {
    if (!owner(request)) return ownersOnly(reply);
    const { method, base, note } = request.body ?? {};
    const said = typeof note === "string" ? note.trim() : "";
    if (!said || said.length > 300) return refuse(reply, 400, "NOTE_NEEDED", "say in a line why the method is changing (up to 300 characters)");
    if (typeof base !== "string" || !method || typeof method !== "object") return refuse(reply, 400, "INVALID_METHOD", "send { method, base, note }");
    const done = await publishEdit(method as Method, base, said);
    if ("conflict" in done) return refuse(reply, 409, "METHOD_CHANGED", `someone published ${done.conflict} while you were editing. Reload to see it, then make your change again`);
    if ("problem" in done) return refuse(reply, 400, "INVALID_METHOD", done.problem);
    return reply.code(201).send(done);
  });
  app.post<{ Body: { version?: unknown } }>("/api/ex/method/restore", async (request, reply) => {
    if (!owner(request)) return ownersOnly(reply);
    const version = typeof request.body?.version === "string" ? request.body.version : "";
    const done = await restoreVersion(version);
    if (done === "not found") return refuse(reply, 404, "VERSION_NOT_FOUND", `no version ${version}`);
    if (done !== "restored" && done !== "already live") return refuse(reply, 400, "CANNOT_RESTORE", done);
    return { version, result: done };
  });
  app.get<{ Querystring: Query }>("/api/ex/unmapped", async (request, reply) => {
    const days = Number(request.query.days ?? 28);
    if (![7, 28, 84].includes(days)) return refuse(reply, 400, "INVALID_DAYS", "days must be 7, 28 or 84");
    const tasks = await unmappedTasks(days);
    return tasks ? { days, tasks } : noMethod(reply);
  });

  app.get("/api/ex/trust", async (_request, reply) => {
    const readiness = await readinessReport();
    if (!readiness) return noMethod(reply);
    const [versions, erasures] = await Promise.all([
      pool.query(`SELECT version, live, note, published_at AS "publishedAt" FROM ex_method ORDER BY published_at DESC`),
      pool.query<{ requests: number; last: Date | null }>("SELECT count(*)::int AS requests, max(deleted_at) AS last FROM deletion_log WHERE reason = 'person request'"),
    ]);
    const { settings } = currentSpace();
    return { groupsOnly: groupsOnly(), minPeople: MIN_PEOPLE, retentionDays: settings.retentionDays, readiness, versions: versions.rows, erasures: erasures.rows[0] };
  });

  // The right to erasure (DPDP). Says how much was deleted, never what.
  app.post<{ Body: { employeeId?: unknown } }>("/api/ex/erase", async (request: FastifyRequest<{ Body: { employeeId?: unknown } }>, reply) => {
    if (request.role !== "admin" && request.role !== "owner") return refuse(reply, 403, "ADMIN_ONLY", "only a workspace owner can erase someone's data");
    const id = typeof request.body?.employeeId === "string" ? request.body.employeeId.trim() : "";
    if (!/^[A-Za-z0-9._@:+-]{1,128}$/.test(id)) return refuse(reply, 400, "INVALID_ID", "give the employee ID exactly as the app sends it");
    const found = await pool.query<{ person_id: string; visitor_ids: string[] }>("SELECT person_id, visitor_ids FROM profiles WHERE member_number = $1", [pseudonym(id)]);
    const person = found.rows[0];
    if (!person) return refuse(reply, 404, "NOTHING_HELD", "nothing is held under that employee ID");
    const { eventsDeleted } = await forgetPerson(person.person_id, person.visitor_ids, request.log);
    return { erased: true, eventsDeleted };
  });

  // ---------- Explore ----------

  const parseAsk = (query: Query): Ask | string => {
    let where: Rule[] = [];
    try { where = query.where ? JSON.parse(query.where) : []; } catch { return "where must be JSON"; }
    if (!Array.isArray(where)) return "where must be a list";
    return { rows: query.rows ?? "task", by: query.split || null, metrics: (query.metrics ?? "tasks").split(",").filter(Boolean), where };
  };
  app.get<{ Querystring: Query }>("/api/ex/explore", async (request, reply) => {
    const scope = scopeOf(request.query);
    if ("problem" in scope) return refuse(reply, 400, scope.code, scope.problem);
    const method = await liveMethod();
    if (!method) return noMethod(reply);
    const ask = parseAsk(request.query);
    const problem = typeof ask === "string" ? ask : askProblem(ask, method);
    if (problem) return refuse(reply, 400, "INVALID_EXPLORE", problem);
    return exploreReport(scope, ask as Ask);
  });

  app.get("/api/ex/segments", async () => ({
    segments: (await pool.query(`SELECT id, name, rules, created_by AS "createdBy", created_at AS "createdAt" FROM ex_segments ORDER BY name`)).rows,
  }));
  app.post<{ Body: { name?: unknown; rules?: unknown } }>("/api/ex/segments", async (request, reply) => {
    const method = await liveMethod();
    if (!method) return noMethod(reply);
    const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
    const rules = request.body?.rules as Rule[];
    if (!name || name.length > 60) return refuse(reply, 400, "INVALID_NAME", "give the segment a name of up to 60 characters");
    const problem = Array.isArray(rules) && rules.length ? askProblem({ rows: "task", by: null, metrics: ["tasks"], where: rules }, method) : "a segment needs at least one condition";
    if (problem) return refuse(reply, 400, "INVALID_RULES", problem);
    const { rows } = await pool.query(`INSERT INTO ex_segments (name, rules, created_by) VALUES ($1, $2, $3) RETURNING id, name, rules`, [name, JSON.stringify(rules), request.who?.login ?? ""]);
    return reply.code(201).send({ segment: rows[0] });
  });
  app.delete<{ Params: { id: string } }>("/api/ex/segments/:id", async (request, reply) => {
    if (!UUID.test(request.params.id)) return refuse(reply, 404, "SEGMENT_NOT_FOUND", "no segment with that id");
    const { rowCount } = await pool.query("DELETE FROM ex_segments WHERE id = $1", [request.params.id]);
    return rowCount ? reply.code(204).send() : refuse(reply, 404, "SEGMENT_NOT_FOUND", "no segment with that id");
  });

  // Saved Explore views: a name and the address that rebuilds the view.
  app.get("/api/ex/views", async () => ({
    views: (await pool.query(`SELECT id, name, query, created_by AS "createdBy", created_at AS "createdAt" FROM ex_views ORDER BY name`)).rows,
  }));
  app.post<{ Body: { name?: unknown; query?: unknown } }>("/api/ex/views", async (request, reply) => {
    const method = await liveMethod();
    if (!method) return noMethod(reply);
    const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
    const query = typeof request.body?.query === "string" ? request.body.query.replace(/^\?/, "") : "";
    if (!name || name.length > 60) return refuse(reply, 400, "INVALID_NAME", "give the view a name of up to 60 characters");
    if (!query || query.length > 2000) return refuse(reply, 400, "INVALID_VIEW", "query must be the view's address, up to 2000 characters");
    const ask = parseAsk(Object.fromEntries(new URLSearchParams(query)) as Query);
    const problem = typeof ask === "string" ? ask : askProblem(ask, method);
    if (problem) return refuse(reply, 400, "INVALID_VIEW", problem);
    const { rows } = await pool.query(`INSERT INTO ex_views (name, query, created_by) VALUES ($1, $2, $3) RETURNING id, name, query`, [name, query, request.who?.login ?? ""]);
    return reply.code(201).send({ view: rows[0] });
  });
  app.delete<{ Params: { id: string } }>("/api/ex/views/:id", async (request, reply) => {
    if (!UUID.test(request.params.id)) return refuse(reply, 404, "VIEW_NOT_FOUND", "no view with that id");
    const { rowCount } = await pool.query("DELETE FROM ex_views WHERE id = $1", [request.params.id]);
    return rowCount ? reply.code(204).send() : refuse(reply, 404, "VIEW_NOT_FOUND", "no view with that id");
  });

  // ---------- People: one employee at a time, for the few allowed ----------

  const allowed = (request: FastifyRequest) => Boolean(request.who && mayOpenProfiles(request.who.user, request.who.platformAdmin, currentSpace()));
  const noAccess = (reply: FastifyReply) =>
    refuse(reply, 403, "NO_PROFILE_ACCESS", "opening one employee's profile needs profile access, which a platform admin gives in Data, Access");

  app.get<{ Querystring: { limit?: string } }>("/api/ex/people", async (request, reply) => {
    if (!allowed(request)) return noAccess(reply);
    const limit = Math.min(200, Math.max(1, Number(request.query.limit) || 50));
    return { people: await listPeople(limit), synthetic: currentSpace().sandbox === "demo" };
  });
  // POST, so the employee ID travels in the body: it never appears in an
  // address, the server's request log or the audit log.
  app.post<{ Body: { employeeId?: unknown } }>("/api/ex/people/find", async (request, reply) => {
    if (!allowed(request)) return noAccess(reply);
    const given = typeof request.body?.employeeId === "string" ? request.body.employeeId.trim() : "";
    if (!/^[A-Za-z0-9._@:+-]{1,128}$/.test(given)) return refuse(reply, 400, "INVALID_ID", "type an employee ID, like 104233");
    const id = await findPerson(given);
    return id ? { id } : refuse(reply, 404, "NOT_FOUND", "nothing is held about that employee ID yet");
  });
  app.get<{ Params: { id: string } }>("/api/ex/people/:id", async (request, reply) => {
    if (!allowed(request)) return noAccess(reply);
    if (!isPseudonym(request.params.id) || !(await findPerson(request.params.id))) return refuse(reply, 404, "NOT_FOUND", "no profile with that id");
    return personProfile(request.params.id);
  });
}
