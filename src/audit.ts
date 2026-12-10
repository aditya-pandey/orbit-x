// The audit log: one row in control.audit_log for every change made through
// the console or its API (any request that isn't a read), with who made it,
// in which workspace and sandbox, and how it ended. Events from websites
// (/collect) aren't changes to the workspace, so they aren't logged here.
// Adobe equivalent: the audit log of user actions.

import type { FastifyInstance } from "fastify";
import { controlPool } from "./db.ts";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

export function registerAudit(app: FastifyInstance): void {
  app.addHook("onResponse", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    // Changes are recorded, and so are downloads of people (a bulk copy of
    // personal data leaving orbit experience).
    const isExport = request.method === "GET" && path.endsWith(".csv");
    if ((READS.has(request.method) && !isExport) || !path.startsWith("/api/")) return;
    const body = request.body as Record<string, unknown> | undefined;
    // A sign-in names who tried (never the password).
    const login = request.who?.login ?? (path === "/api/login" && typeof body?.username === "string" ? body.username.slice(0, 120) : "(not signed in)");
    const detail = request.routeOptions?.url && request.routeOptions.url !== path ? request.routeOptions.url : "";
    try {
      await controlPool.query(
        `INSERT INTO audit_log (user_id, user_login, workspace_slug, sandbox, method, path, status, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [request.who?.user?.id ?? null, login, request.space?.workspaceSlug ?? null, request.space?.sandbox ?? null,
          request.method, path.slice(0, 300), reply.statusCode, detail],
      );
    } catch (error) {
      // A failed audit write must not break the request it describes; it's logged.
      request.log.error(error, "could not write the audit log");
    }
  });
}
