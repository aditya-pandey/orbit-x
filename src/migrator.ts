// Applies migrations: the control area's (migrations/control/*.sql) to the
// "control" schema, and the workspace migrations (migrations/*.sql) to every
// sandbox's own schema. Each schema remembers what it has applied in its
// own schema_migrations table, so running again only applies new files.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type pg from "pg";
import { adminPool, controlPool, poolForSchema } from "./db.ts";

const root = path.join(import.meta.dirname, "..", "migrations");
const CONTROL_DIR = path.join(root, "control");
const WORKSPACE_DIR = root;

type Say = (line: string) => void;

async function sqlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  // Sorting by name is why files start with 001_, 002_, and so on.
  return entries.filter((e) => e.isFile() && e.name.endsWith(".sql")).map((e) => e.name).sort();
}

// Applies dir's new files with one pool (whose search_path is the schema).
async function applyAll(target: pg.Pool, dir: string, label: string, say: Say): Promise<number> {
  await target.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   text        PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const applied = new Set((await target.query<{ filename: string }>("SELECT filename FROM schema_migrations")).rows.map((r) => r.filename));
  const client = await target.connect();
  let count = 0;
  try {
    for (const filename of await sqlFiles(dir)) {
      if (applied.has(filename)) continue;
      const sql = await readFile(path.join(dir, filename), "utf8");
      // One transaction per file: the SQL and its schema_migrations row
      // succeed together or not at all, so nothing is left half-applied.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${label}: ${filename} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      say(`applied ${label} ${filename}`);
      count += 1;
    }
  } finally {
    client.release();
  }
  return count;
}

export async function migrateControl(say: Say): Promise<void> {
  await adminPool.query("CREATE SCHEMA IF NOT EXISTS control");
  const n = await applyAll(controlPool, CONTROL_DIR, "control", say);
  if (!n) say("control: up to date");
}

// Builds or updates one sandbox's schema.
export async function migrateSandbox(schema: string, say: Say): Promise<void> {
  // poolForSchema refuses anything but a plain ws_... name, so it's safe to
  // put into the CREATE SCHEMA statement (names can't be $1 parameters).
  const target = poolForSchema(schema);
  await adminPool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  const n = await applyAll(target, WORKSPACE_DIR, schema, say);
  if (!n) say(`${schema}: up to date`);
}

export async function migrateEverything(say: Say): Promise<void> {
  await migrateControl(say);
  const sandboxes = (await controlPool.query<{ schema_name: string }>("SELECT schema_name FROM sandboxes ORDER BY schema_name")).rows;
  for (const { schema_name } of sandboxes) await migrateSandbox(schema_name, say);
  // A database from before workspaces keeps everything in "public".
  const old = await adminPool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'events'");
  if (old.rowCount) {
    say("Note: this database still has the old single-workspace layout in the public schema.");
    say('      Adopt it as a workspace with: npm run workspace -- adopt msil "Maruti Suzuki India" --from public');
  }
  if (!sandboxes.length) say('No workspaces yet. Create one with: npm run workspace -- create msil "Maruti Suzuki India"');
}
