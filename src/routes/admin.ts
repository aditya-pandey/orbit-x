// The admin APIs behind /app/admin. Who may do what:
//   platform admin  everything: create workspaces, add and change users,
//                   any workspace's settings, websites and members
//   workspace owner their own workspace's settings, allowed websites and
//                   members (existing users only), and its audit log
//   anyone signed in  their own password (src/auth.ts)
// Adobe equivalent: the Admin Console (users, roles, sandboxes) and the
// audit log.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { controlPool, poolForSchema } from "../db.ts";
import { allSpaces } from "../spaces.ts";
import { allUsers, loadUsers, userById, userByLogin, type Role } from "../users.ts";
import { hashPassword, temporaryPassword, type Who } from "../auth.ts";
import { ORIGIN, createWorkspace, knownTimeZone, type NewWorkspace } from "../workspace-admin.ts";
import { loadSpaces } from "../spaces.ts";

const ROLES: Role[] = ["viewer", "editor", "owner"];
const LOGIN = /^[a-z0-9._@+-]{2,120}$/;

function fail(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ error: { code, message } });
}

const who = (request: FastifyRequest): Who => request.who!;
const isAdmin = (w: Who) => w.platformAdmin;

// Workspaces this person runs: all for an admin, else those they own.
function ownedWorkspaceIds(w: Who): Set<string> {
  if (w.platformAdmin) return new Set(allSpaces().map((s) => s.workspaceId));
  return new Set([...(w.user?.memberships ?? new Map()).entries()].filter(([, r]) => r === "owner").map(([id]) => id));
}

function workspaceBySlug(slug: string) {
  return allSpaces().find((s) => s.workspaceSlug === slug);
}

type WorkspaceRow = {
  id: string; slug: string; name: string; time_zone: string; currency: string; retention_days: number;
  primary_conversion_event: string; primary_conversion_label: string; allow_test_traffic: boolean; app_url: string;
  shift_windows: Record<string, [string, string]> | null;
  features: { commerce?: boolean; employeeExperience?: boolean } | null;
  created_at: Date;
};

async function describeWorkspaces(ids: Set<string>) {
  const rows = (await controlPool.query<WorkspaceRow>("SELECT * FROM workspaces ORDER BY created_at")).rows.filter((w) => ids.has(w.id));
  const out = [];
  for (const w of rows) {
    const spaces = allSpaces().filter((s) => s.workspaceId === w.id);
    const sandboxes = [];
    for (const s of spaces) {
      const origins = (await controlPool.query<{ origin: string }>("SELECT origin FROM allowed_origins WHERE sandbox_id = $1 ORDER BY origin", [s.sandboxId])).rows.map((r) => r.origin);
      // The write keys' names and kinds (never the keys: only hashes are stored).
      const sources = (await poolForSchema(s.schema).query<{ id: string; name: string; kind: string; active: boolean }>("SELECT id, name, kind, active FROM sources ORDER BY id")).rows;
      const events = (await poolForSchema(s.schema).query<{ n: number }>("SELECT count(*)::int AS n FROM events")).rows[0]?.n ?? 0;
      sandboxes.push({ name: s.sandbox, schema: s.schema, origins, sources, events });
    }
    const members = allUsers()
      .filter((u) => u.memberships.has(w.id))
      .map((u) => ({ userId: u.id, login: u.login, name: u.name, role: u.memberships.get(w.id), profileAccess: u.profileAccess.has(w.id), disabled: u.disabled }))
      .sort((a, b) => a.login.localeCompare(b.login));
    out.push({
      id: w.id, slug: w.slug, name: w.name, createdAt: w.created_at,
      settings: {
        timeZone: w.time_zone, currency: w.currency, retentionDays: w.retention_days,
        conversion: w.primary_conversion_event, conversionLabel: w.primary_conversion_label,
        allowTestTraffic: w.allow_test_traffic, appUrl: w.app_url,
        shiftWindows: w.shift_windows ?? { A: ["06:00", "14:30"], B: ["14:00", "22:30"], C: ["22:00", "06:30"], G: ["08:30", "17:15"] },
        features: { commerce: w.features?.commerce === true, employeeExperience: w.features?.employeeExperience !== false },
      },
      sandboxes,
      members,
    });
  }
  return out;
}

function describeUsers() {
  const names = new Map(allSpaces().map((s) => [s.workspaceId, s.workspaceSlug]));
  return allUsers()
    .map((u) => ({
      id: u.id, login: u.login, name: u.name, platformAdmin: u.platformAdmin, disabled: u.disabled,
      mustChangePassword: u.mustChangePassword,
      memberships: [...u.memberships.entries()].map(([id, role]) => ({ workspace: names.get(id) ?? id, role })),
    }))
    .sort((a, b) => a.login.localeCompare(b.login));
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // Everything the admin page shows, limited to what this person may see.
  app.get("/api/admin/overview", async (request) => {
    const w = who(request);
    const owned = ownedWorkspaceIds(w);
    const lastSignIns = new Map((await controlPool.query<{ id: string; last_sign_in_at: Date | null }>("SELECT id, last_sign_in_at FROM users")).rows.map((r) => [r.id, r.last_sign_in_at]));
    return {
      me: { login: w.login, platformAdmin: w.platformAdmin, owns: [...owned].length },
      workspaces: await describeWorkspaces(owned),
      users: isAdmin(w) ? describeUsers().map((u) => ({ ...u, lastSignInAt: lastSignIns.get(u.id) ?? null })) : [],
    };
  });

  // Create a workspace with prod and dev sandboxes. The keys are in the answer
  // once and never again.
  app.post<{ Body: Partial<NewWorkspace> }>("/api/admin/workspaces", async (request, reply) => {
    if (!isAdmin(who(request))) return fail(reply, 403, "ADMIN_ONLY", "only a platform admin can create workspaces");
    const b = request.body ?? {};
    const w: NewWorkspace = {
      slug: String(b.slug ?? "").trim(), name: String(b.name ?? "").trim(),
      timeZone: String(b.timeZone ?? "UTC"), currency: String(b.currency ?? "GBP").toUpperCase(),
      conversion: String(b.conversion ?? "order.completed"), conversionLabel: String(b.conversionLabel ?? "Conversions"),
      retention: Number(b.retention ?? 395), allowTest: b.allowTest === true, appUrl: String(b.appUrl ?? ""),
      origins: Array.isArray(b.origins) ? b.origins.map(String).filter(Boolean) : [],
      keepStarter: b.keepStarter === true,
    };
    if (workspaceBySlug(w.slug)) return fail(reply, 409, "WORKSPACE_TAKEN", `there's already a workspace called ${w.slug}`);
    try {
      const { keys } = await createWorkspace(w, (line) => request.log.info(line));
      await loadSpaces();
      return reply.code(201).send({ slug: w.slug, keys });
    } catch (error) {
      return fail(reply, 400, "INVALID_WORKSPACE", error instanceof Error ? error.message : String(error));
    }
  });

  // A workspace's settings (owners and admins).
  app.patch<{ Params: { slug: string }; Body: Record<string, unknown> }>("/api/admin/workspaces/:slug", async (request, reply) => {
    const space = workspaceBySlug(request.params.slug);
    if (!space || !ownedWorkspaceIds(who(request)).has(space.workspaceId)) return fail(reply, 404, "WORKSPACE_NOT_FOUND", "no such workspace, or it isn't yours to change");
    const b = request.body ?? {};
    const sets: [string, unknown][] = [];
    if (b.name !== undefined) {
      if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80) return fail(reply, 400, "INVALID_SETTING", "the name is 1 to 80 characters");
      sets.push(["name", b.name.trim()]);
    }
    if (b.timeZone !== undefined) {
      if (typeof b.timeZone !== "string" || !knownTimeZone(b.timeZone)) return fail(reply, 400, "INVALID_SETTING", "unknown time zone");
      sets.push(["time_zone", b.timeZone]);
    }
    if (b.currency !== undefined) {
      if (typeof b.currency !== "string" || !/^[A-Z]{3}$/.test(b.currency)) return fail(reply, 400, "INVALID_SETTING", "currency is a 3-letter code");
      sets.push(["currency", b.currency]);
    }
    if (b.retentionDays !== undefined) {
      if (!Number.isInteger(b.retentionDays) || (b.retentionDays as number) < 1) return fail(reply, 400, "INVALID_SETTING", "days to keep events: a whole number, 1 or more");
      sets.push(["retention_days", b.retentionDays]);
    }
    if (b.conversion !== undefined) {
      if (typeof b.conversion !== "string" || !/^[a-z0-9._-]{1,80}$/.test(b.conversion)) return fail(reply, 400, "INVALID_SETTING", "the main conversion is an event type");
      sets.push(["primary_conversion_event", b.conversion]);
    }
    if (b.conversionLabel !== undefined) {
      if (typeof b.conversionLabel !== "string" || !b.conversionLabel.trim() || b.conversionLabel.length > 40) return fail(reply, 400, "INVALID_SETTING", "the conversion's name is 1 to 40 characters");
      sets.push(["primary_conversion_label", b.conversionLabel.trim()]);
    }
    if (b.allowTestTraffic !== undefined) {
      if (typeof b.allowTestTraffic !== "boolean") return fail(reply, 400, "INVALID_SETTING", "allowTestTraffic is true or false");
      sets.push(["allow_test_traffic", b.allowTestTraffic]);
    }
    if (b.appUrl !== undefined) {
      if (typeof b.appUrl !== "string" || (b.appUrl && !/^https?:\/\/\S{1,300}$/.test(b.appUrl))) return fail(reply, 400, "INVALID_SETTING", "the site link starts with https://");
      sets.push(["app_url", b.appUrl]);
    }
    if (b.features !== undefined && typeof b.features === "object" && b.features !== null) {
      const f = b.features as Record<string, unknown>;
      sets.push(["features", JSON.stringify({ commerce: f.commerce === true, employeeExperience: f.employeeExperience !== false })]);
    }
    if (b.shiftWindows !== undefined && typeof b.shiftWindows === "object" && b.shiftWindows !== null) {
      const clean: Record<string, [string, string]> = {};
      for (const [code, pair] of Object.entries(b.shiftWindows as Record<string, unknown>)) {
        if (/^[A-Za-z0-9_-]{1,12}$/.test(code) && Array.isArray(pair) && pair.length === 2
            && typeof pair[0] === "string" && /^\d{2}:\d{2}$/.test(pair[0])
            && typeof pair[1] === "string" && /^\d{2}:\d{2}$/.test(pair[1])) {
          clean[code.toUpperCase()] = [pair[0], pair[1]];
        }
      }
      if (Object.keys(clean).length === 0) return fail(reply, 400, "INVALID_SETTING", "shiftWindows must map shift codes like A to [\"06:00\",\"14:30\"]");
      sets.push(["shift_windows", JSON.stringify(clean)]);
    }
    if (!sets.length) return fail(reply, 400, "NOTHING_TO_CHANGE", "send at least one setting");
    // Column names come from the fixed list above, never from the request.
    await controlPool.query(
      `UPDATE workspaces SET ${sets.map(([col], i) => `${col} = $${i + 2}`).join(", ")} WHERE id = $1`,
      [space.workspaceId, ...sets.map(([, v]) => v)],
    );
    await loadSpaces();
    return { updated: sets.map(([col]) => col) };
  });

  // Allowed websites per sandbox (owners and admins).
  app.route<{ Params: { slug: string }; Body: { sandbox?: unknown; origin?: unknown } }>({
    method: ["POST", "DELETE"],
    url: "/api/admin/workspaces/:slug/origins",
    handler: async (request, reply) => {
      const b = request.body ?? {};
      const space = allSpaces().find((s) => s.workspaceSlug === request.params.slug && s.sandbox === b.sandbox);
      if (!space || !ownedWorkspaceIds(who(request)).has(space.workspaceId)) return fail(reply, 404, "SANDBOX_NOT_FOUND", "no such sandbox, or it isn't yours to change");
      if (typeof b.origin !== "string" || !ORIGIN.test(b.origin)) return fail(reply, 400, "INVALID_ORIGIN", "a website address looks like https://shop.example (no path)");
      if (request.method === "POST") {
        await controlPool.query("INSERT INTO allowed_origins (sandbox_id, origin) VALUES ($1, $2) ON CONFLICT DO NOTHING", [space.sandboxId, b.origin]);
      } else {
        await controlPool.query("DELETE FROM allowed_origins WHERE sandbox_id = $1 AND origin = $2", [space.sandboxId, b.origin]);
      }
      await loadSpaces();
      return { ok: true };
    },
  });

  // Add a user (admins). They get a temporary password, shown once, and must
  // change it when they first sign in.
  app.post<{ Body: { login?: unknown; name?: unknown; platformAdmin?: unknown } }>("/api/admin/users", async (request, reply) => {
    if (!isAdmin(who(request))) return fail(reply, 403, "ADMIN_ONLY", "only a platform admin can add users");
    const login = typeof request.body?.login === "string" ? request.body.login.trim().toLowerCase() : "";
    const name = typeof request.body?.name === "string" ? request.body.name.trim().slice(0, 80) : "";
    if (!LOGIN.test(login)) return fail(reply, 400, "INVALID_LOGIN", "a login is an email address or a short name (letters, numbers, . _ @ + -)");
    if (userByLogin(login)) return fail(reply, 409, "LOGIN_TAKEN", `there's already a user ${login}`);
    const password = temporaryPassword();
    const res = await controlPool.query<{ id: string }>(
      "INSERT INTO users (login, name, password_hash, platform_admin, must_change_password) VALUES ($1, $2, $3, $4, true) RETURNING id",
      [login, name, hashPassword(password), request.body?.platformAdmin === true],
    );
    await loadUsers();
    return reply.code(201).send({ id: res.rows[0]!.id, login, temporaryPassword: password });
  });

  // Change a user (admins): name, disabled, platform admin, or a new
  // temporary password. You can't lock yourself out.
  app.patch<{ Params: { id: string }; Body: { name?: unknown; disabled?: unknown; platformAdmin?: unknown; resetPassword?: unknown } }>("/api/admin/users/:id", async (request, reply) => {
    const w = who(request);
    if (!isAdmin(w)) return fail(reply, 403, "ADMIN_ONLY", "only a platform admin can change users");
    const target = userById(request.params.id);
    if (!target) return fail(reply, 404, "USER_NOT_FOUND", "no such user");
    const b = request.body ?? {};
    const self = w.user?.id === target.id;
    if (self && (b.disabled === true || b.platformAdmin === false)) return fail(reply, 400, "SELF_LOCKOUT", "you can't disable yourself or remove your own admin rights");
    let temporary: string | null = null;
    if (typeof b.name === "string") await controlPool.query("UPDATE users SET name = $2 WHERE id = $1", [target.id, b.name.trim().slice(0, 80)]);
    if (typeof b.disabled === "boolean") await controlPool.query("UPDATE users SET disabled = $2 WHERE id = $1", [target.id, b.disabled]);
    if (typeof b.platformAdmin === "boolean") await controlPool.query("UPDATE users SET platform_admin = $2 WHERE id = $1", [target.id, b.platformAdmin]);
    if (b.resetPassword === true) {
      temporary = temporaryPassword();
      await controlPool.query("UPDATE users SET password_hash = $2, must_change_password = true WHERE id = $1", [target.id, hashPassword(temporary)]);
    }
    await loadUsers();
    return { id: target.id, temporaryPassword: temporary };
  });

  // Remove a person entirely (admins; not yourself). Their memberships go
  // with them; the audit log keeps their login as it was.
  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", async (request, reply) => {
    const w = who(request);
    if (!isAdmin(w)) return fail(reply, 403, "ADMIN_ONLY", "only a platform admin can remove people");
    const target = userById(request.params.id);
    if (!target) return fail(reply, 404, "USER_NOT_FOUND", "no such user");
    if (w.user?.id === target.id) return fail(reply, 400, "SELF_LOCKOUT", "you can't remove yourself");
    await controlPool.query("DELETE FROM users WHERE id = $1", [target.id]);
    await loadUsers();
    return reply.code(204).send();
  });

  // Give someone a role in a workspace, change it, or remove them (role: null).
  // Admins: anyone, anywhere. Owners: in their workspace, not themselves.
  app.put<{ Body: { login?: unknown; workspace?: unknown; role?: unknown } }>("/api/admin/memberships", async (request, reply) => {
    const w = who(request);
    const space = typeof request.body?.workspace === "string" ? workspaceBySlug(request.body.workspace) : undefined;
    if (!space || !ownedWorkspaceIds(w).has(space.workspaceId)) return fail(reply, 404, "WORKSPACE_NOT_FOUND", "no such workspace, or it isn't yours to change");
    const target = typeof request.body?.login === "string" ? userByLogin(request.body.login) : undefined;
    if (!target) return fail(reply, 404, "USER_NOT_FOUND", "no user with that login (a platform admin adds users first)");
    if (!w.platformAdmin && target.id === w.user?.id) return fail(reply, 400, "SELF_LOCKOUT", "ask a platform admin to change your own role");
    const role = request.body?.role;
    if (role === null) {
      await controlPool.query("DELETE FROM memberships WHERE user_id = $1 AND workspace_id = $2", [target.id, space.workspaceId]);
    } else if (typeof role === "string" && (ROLES as string[]).includes(role)) {
      await controlPool.query(
        `INSERT INTO memberships (user_id, workspace_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, workspace_id) DO UPDATE SET role = EXCLUDED.role`,
        [target.id, space.workspaceId, role],
      );
    } else {
      return fail(reply, 400, "INVALID_ROLE", "role is viewer, editor, owner, or null to remove");
    }
    await loadUsers();
    return { login: target.login, workspace: space.workspaceSlug, role };
  });

  // Let a member open one employee's profile in this workspace, or stop them.
  // Platform admins only: owners can give roles, but not this.
  app.put<{ Body: { login?: unknown; workspace?: unknown; profileAccess?: unknown } }>("/api/admin/profile-access", async (request, reply) => {
    const w = who(request);
    if (!w.platformAdmin) return fail(reply, 403, "ADMINS_ONLY", "only a platform admin can let someone open profiles");
    const space = typeof request.body?.workspace === "string" ? workspaceBySlug(request.body.workspace) : undefined;
    if (!space) return fail(reply, 404, "WORKSPACE_NOT_FOUND", "no such workspace");
    const target = typeof request.body?.login === "string" ? userByLogin(request.body.login) : undefined;
    if (!target || !target.memberships.has(space.workspaceId)) return fail(reply, 404, "USER_NOT_FOUND", "give them a role in this workspace first");
    if (typeof request.body?.profileAccess !== "boolean") return fail(reply, 400, "INVALID_ACCESS", "profileAccess is true or false");
    await controlPool.query("UPDATE memberships SET profile_access = $3 WHERE user_id = $1 AND workspace_id = $2", [target.id, space.workspaceId, request.body.profileAccess]);
    await loadUsers();
    return { login: target.login, workspace: space.workspaceSlug, profileAccess: request.body.profileAccess };
  });

  // The audit log: everything for an admin, else the workspaces you own.
  app.get<{ Querystring: { workspace?: string; limit?: string } }>("/api/admin/audit", async (request, reply) => {
    const w = who(request);
    const owned = allSpaces().filter((s) => ownedWorkspaceIds(w).has(s.workspaceId)).map((s) => s.workspaceSlug);
    if (!w.platformAdmin && owned.length === 0) return fail(reply, 403, "OWNERS_ONLY", "the audit log is for workspace owners and platform admins");
    const limit = Math.min(500, Math.max(1, Number(request.query.limit ?? 100) || 100));
    const only = request.query.workspace ?? null;
    if (only && !w.platformAdmin && !owned.includes(only)) return fail(reply, 404, "WORKSPACE_NOT_FOUND", "no such workspace, or it isn't yours");
    const rows = (await controlPool.query(
      `SELECT at, user_login AS "login", workspace_slug AS "workspace", sandbox, method, path, status, detail
       FROM audit_log
       WHERE ($1::text IS NULL OR workspace_slug = $1)
         AND ($2::boolean OR workspace_slug = ANY ($3::text[]))
       ORDER BY at DESC, id DESC LIMIT $4`,
      [only, w.platformAdmin, owned, limit],
    )).rows;
    return { entries: rows };
  });
}
