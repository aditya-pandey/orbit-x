// Console users and what they may do in each workspace (control.users and
// control.memberships), kept in memory so each request can check access
// without a database round trip. Reloaded whenever Postgres says users or
// memberships changed (the orbit_spaces message, see spaces.ts).
// Adobe equivalent: Admin Console users, product profiles and roles.

import { controlPool, type Space } from "./db.ts";

export type Role = "viewer" | "editor" | "owner";
export type User = {
  id: string;
  login: string;
  name: string;
  passwordHash: string;
  platformAdmin: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  memberships: Map<string, Role>; // workspace id → role
  // Workspaces where this user may open one employee's profile.
  profileAccess: Set<string>;
};

let byId = new Map<string, User>();
let byLogin = new Map<string, User>();

export async function loadUsers(): Promise<void> {
  const [users, members] = await Promise.all([
    controlPool.query<{ id: string; login: string; name: string; password_hash: string; platform_admin: boolean; disabled: boolean; must_change_password: boolean }>(
      "SELECT id, login, name, password_hash, platform_admin, disabled, must_change_password FROM users",
    ),
    controlPool.query<{ user_id: string; workspace_id: string; role: Role; profile_access: boolean }>("SELECT user_id, workspace_id, role, profile_access FROM memberships"),
  ]);
  const nextById = new Map<string, User>();
  for (const u of users.rows) {
    nextById.set(u.id, {
      id: u.id, login: u.login, name: u.name, passwordHash: u.password_hash, platformAdmin: u.platform_admin,
      disabled: u.disabled, mustChangePassword: u.must_change_password, memberships: new Map(), profileAccess: new Set(),
    });
  }
  for (const m of members.rows) {
    const user = nextById.get(m.user_id);
    user?.memberships.set(m.workspace_id, m.role);
    if (m.profile_access) user?.profileAccess.add(m.workspace_id);
  }
  byId = nextById;
  byLogin = new Map([...nextById.values()].map((u) => [u.login, u]));
}

export function userById(id: string): User | undefined {
  return byId.get(id);
}

export function userByLogin(login: string): User | undefined {
  return byLogin.get(login.trim().toLowerCase());
}

export function allUsers(): User[] {
  return [...byId.values()];
}

// What this user may do in this sandbox's workspace: "admin" for a platform
// admin, their role there, or null (no access at all).
export function roleIn(user: User, space: Space): Role | "admin" | null {
  if (user.platformAdmin) return "admin";
  return user.memberships.get(space.workspaceId) ?? null;
}

// Whether this user may open one employee's profile in this workspace:
// platform admins always; anyone else only when an admin has said so.
export function mayOpenProfiles(user: User | null, platformAdmin: boolean, space: Space): boolean {
  if (platformAdmin) return true;
  return Boolean(user && user.memberships.has(space.workspaceId) && user.profileAccess.has(space.workspaceId));
}

// The first time a server starts with users, the admin from .env becomes the
// platform admin (ADMIN_USER, ADMIN_PASSWORD_HASH). After that, users are
// managed in the console; .env isn't read for them again.
export async function bootstrapAdmin(login: string, passwordHash: string, log: { info: (m: string) => void }): Promise<void> {
  if (!passwordHash) return;
  const existing = await controlPool.query("SELECT 1 FROM users LIMIT 1");
  if (existing.rowCount) return;
  await controlPool.query(
    "INSERT INTO users (login, name, password_hash, platform_admin) VALUES ($1, $2, $3, true)",
    [login.trim().toLowerCase(), "Platform admin", passwordHash],
  );
  log.info(`created the platform admin "${login}" from .env (first start with users)`);
  await loadUsers();
}
