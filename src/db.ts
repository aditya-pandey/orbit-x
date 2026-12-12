// Database connections, one set per sandbox.
//
// Every workspace sandbox (e.g. the club's "prod") is its own Postgres
// schema, with the same tables and views as every other. Each sandbox gets
// its own small connection pool whose search_path points at its schema, so
// "SELECT ... FROM events" finds that sandbox's events and no one else's.
//
// Code everywhere keeps writing pool.query(...). `pool` is a stand-in that
// looks up the sandbox of the work in progress (the "space", carried by
// AsyncLocalStorage through every await) and uses that sandbox's pool. With
// no space set, it refuses: a forgotten workspace fails loudly, never leaks.
// Adobe equivalent: sandboxes, which keep data apart inside one organization.

import { AsyncLocalStorage } from "node:async_hooks";
import dotenv from "dotenv";
import pg from "pg";

// Load ENV_FILE (defaults to .env) into process.env.
dotenv.config({ path: process.env.ENV_FILE ?? ".env", quiet: true });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  // Fail loudly at startup rather than with a confusing error on the first query.
  throw new Error("DATABASE_URL is not set. Copy .env.example to .env first.");
}

// A workspace's settings: what used to be in .env, now one set per workspace.
export type WorkspaceSettings = {
  timeZone: string;
  currency: string;
  retentionDays: number;
  primaryConversionEvent: string;
  primaryConversionLabel: string;
  allowTestTraffic: boolean;
  appUrl: string;
  shiftWindows: Record<string, [string, string]>;
  features: { commerce: boolean; employeeExperience: boolean; individualAccess: boolean };
};

// One sandbox of one workspace, the unit every query runs inside.
export type Space = {
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  sandbox: string; // "prod", "dev", ...
  sandboxId: string;
  schema: string; // e.g. "ws_club_prod"
  settings: WorkspaceSettings;
};

export const SCHEMA_NAME = /^ws_[a-z0-9_]{1,55}$/;

// If Postgres restarts or drops an idle connection, a pool emits "error".
// Node crashes on an unhandled "error" event, so we log it instead; the pool
// opens a fresh connection for the next query.
function newPool(searchPath: string, max: number): pg.Pool {
  const created = new pg.Pool({
    connectionString: databaseUrl,
    // Set once per connection, so every query on it looks in this schema.
    options: `-c search_path=${searchPath}`,
    max,
    // Pools of sandboxes nobody is using give their connections back.
    idleTimeoutMillis: 10_000,
  });
  created.on("error", (error) => {
    console.error(`Idle database connection failed (${searchPath}):`, error.message);
  });
  return created;
}

// The control area (workspaces, sandboxes, allowed websites).
export const controlPool = newPool("control", 4);

// A pool with no schema chosen: for creating and renaming schemas.
export const adminPool = newPool("public", 2);

const pools = new Map<string, pg.Pool>();

export function poolForSchema(schema: string): pg.Pool {
  // The name goes into a connection option, so it must be a plain identifier.
  if (!SCHEMA_NAME.test(schema)) throw new Error(`not a sandbox schema name: ${schema}`);
  let found = pools.get(schema);
  if (!found) {
    found = newPool(schema, 4);
    pools.set(schema, found);
  }
  return found;
}

const current = new AsyncLocalStorage<Space>();

// Runs fn (and everything it awaits) inside a sandbox.
export function runInSpace<T>(space: Space, fn: () => T): T {
  return current.run(space, fn);
}

// The sandbox of the work in progress, or undefined outside one.
export function currentSpaceOrNull(): Space | undefined {
  return current.getStore();
}

export function currentSpace(): Space {
  const space = current.getStore();
  if (!space) throw new Error("No workspace for this database query (run it inside runInSpace).");
  return space;
}

// The stand-in every module imports as `pool`. Each property is looked up on
// the current sandbox's own pool at the moment it's used.
export const pool: pg.Pool = new Proxy({} as pg.Pool, {
  get(_target, property) {
    if (property === "end") return endAllPools;
    const real = poolForSchema(currentSpace().schema) as unknown as Record<string | symbol, unknown>;
    const value = real[property];
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(real) : value;
  },
});

// Closes every pool, so a script can exit.
export async function endAllPools(): Promise<void> {
  await Promise.all([...pools.values(), controlPool, adminPool].map((p) => p.end().catch(() => {})));
  pools.clear();
}
