// Creating workspaces and their sandboxes, shared by the command line
// (scripts/workspace.ts) and the admin page (src/routes/admin.ts), so both
// do exactly the same thing.

import { randomBytes } from "node:crypto";
import { adminPool, controlPool, poolForSchema } from "./db.ts";
import { migrateControl, migrateSandbox } from "./migrator.ts";
import { hashWriteKey } from "./schemas.ts";

export const SANDBOXES = ["prod", "dev"];
export const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
export const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;

export type NewWorkspace = {
  slug: string;
  name: string;
  timeZone: string;
  currency: string;
  conversion: string;
  conversionLabel: string;
  retention: number;
  allowTest: boolean;
  appUrl: string;
  origins: string[];
  keepStarter?: boolean;
  demoSiteKey?: boolean;
  devKeys?: boolean; // predictable keys, local testing only
  shiftWindows?: Record<string, [string, string]>;
  features?: { commerce?: boolean; employeeExperience?: boolean };
};

export type IssuedKey = { sandbox: string; kind: "web" | "server"; key: string };

type Say = (line: string) => void;

export function schemaFor(slug: string, sandbox: string): string {
  return `ws_${slug.replace(/-/g, "_")}_${sandbox.replace(/-/g, "_")}`;
}

export function knownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

// Plain-language problems with a new workspace, or null if it's fine.
export function workspaceProblem(w: NewWorkspace): string | null {
  if (!SLUG.test(w.slug)) return "the short name (slug) uses lowercase letters, numbers and dashes, starting with a letter";
  if (!w.name.trim() || w.name.length > 80) return "give the workspace a name of up to 80 characters";
  if (!knownTimeZone(w.timeZone)) return `unknown time zone: ${w.timeZone}`;
  if (!/^[A-Z]{3}$/.test(w.currency)) return "currency is a 3-letter code such as GBP";
  if (!/^[a-z0-9._-]{1,80}$/.test(w.conversion)) return "the main conversion must be an event type such as order.completed";
  if (!Number.isInteger(w.retention) || w.retention < 1) return "days to keep events must be a whole number, 1 or more";
  const bad = w.origins.find((o) => !ORIGIN.test(o));
  if (bad) return `not a website address: ${bad} (like https://shop.example)`;
  return null;
}

export async function insertWorkspace(w: NewWorkspace): Promise<string> {
  const shiftWindows = w.shiftWindows ?? { A: ["06:00", "14:30"], B: ["14:00", "22:30"], C: ["22:00", "06:30"], G: ["08:30", "17:15"] };
  const features = { commerce: w.features?.commerce === true, employeeExperience: w.features?.employeeExperience !== false };
  const res = await controlPool.query<{ id: string }>(
    `INSERT INTO workspaces (slug, name, time_zone, currency, retention_days, primary_conversion_event, primary_conversion_label, allow_test_traffic, app_url, shift_windows, features)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [w.slug, w.name.trim(), w.timeZone, w.currency, w.retention, w.conversion, w.conversionLabel, w.allowTest, w.appUrl, JSON.stringify(shiftWindows), JSON.stringify(features)],
  );
  return res.rows[0]!.id;
}

export async function addSandbox(workspaceId: string, sandbox: string, schema: string, origins: string[]): Promise<string> {
  const res = await controlPool.query<{ id: string }>(
    "INSERT INTO sandboxes (workspace_id, name, schema_name) VALUES ($1, $2, $3) RETURNING id",
    [workspaceId, sandbox, schema],
  );
  const id = res.rows[0]!.id;
  for (const origin of origins) {
    await controlPool.query("INSERT INTO allowed_origins (sandbox_id, origin) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, origin]);
  }
  return id;
}

// Remove starter demo rows when creating a fresh enterprise workspace.
export async function removeStarter(schema: string): Promise<void> {
  const db = poolForSchema(schema);
  await db.query("DELETE FROM journeys");
  await db.query("DELETE FROM offers");
  await db.query("DELETE FROM placements");
  await db.query("DELETE FROM segments");
  await db.query("DELETE FROM event_schemas WHERE type IN ('booking.button_clicked', 'member.signed_in', 'stand.preference_saved')");
}

// A web and a server key for a sandbox. Only the hash is stored.
export async function issueKeys(w: NewWorkspace, sandbox: string, schema: string): Promise<IssuedKey[]> {
  const db = poolForSchema(schema);
  if (!(w.demoSiteKey && sandbox === "prod")) await db.query("DELETE FROM sources WHERE id = 'pf-web'");
  const keys: IssuedKey[] = [];
  for (const kind of ["web", "server"] as const) {
    const key = w.devKeys ? `orbit_${w.slug.replace(/-/g, "_")}_${sandbox}_${kind}` : `orb_${kind}_${randomBytes(18).toString("base64url")}`;
    await db.query(
      `INSERT INTO sources (id, name, kind, write_key_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET write_key_hash = EXCLUDED.write_key_hash, active = true`,
      [`${w.slug}-${sandbox}-${kind}`, `${kind === "web" ? "Website" : "Server"} (${sandbox})`, kind, hashWriteKey(key)],
    );
    keys.push({ sandbox, kind, key });
  }
  return keys;
}

// The whole thing: the workspace, a prod and a dev sandbox (each its own
// migrated schema) and their keys, which are returned once and never stored.
export async function createWorkspace(w: NewWorkspace, say: Say): Promise<{ id: string; keys: IssuedKey[] }> {
  const problem = workspaceProblem(w);
  if (problem) throw new Error(problem);
  await migrateControl(say);
  const id = await insertWorkspace(w);
  const keys: IssuedKey[] = [];
  for (const sandbox of SANDBOXES) {
    const schema = schemaFor(w.slug, sandbox);
    await addSandbox(id, sandbox, schema, w.origins);
    await migrateSandbox(schema, say);
    if (!w.keepStarter) await removeStarter(schema);
    keys.push(...(await issueKeys(w, sandbox, schema)));
  }
  return { id, keys };
}

// Turns an existing schema into a new workspace's prod sandbox, without
// copying (a rename), and adds an empty dev sandbox.
export async function adoptWorkspace(w: NewWorkspace, from: string, say: Say): Promise<IssuedKey[]> {
  if (!/^[a-z_][a-z0-9_]*$/.test(from)) throw new Error("adopt needs --from <existing schema>, e.g. --from public");
  const problem = workspaceProblem(w);
  if (problem) throw new Error(problem);
  await migrateControl(say);
  const exists = await adminPool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'events'", [from]);
  if (!exists.rowCount) throw new Error(`schema ${from} has no events table to adopt`);
  const prod = schemaFor(w.slug, "prod");
  poolForSchema(prod); // checks the name before it goes into SQL
  // Rename, don't copy: every table, view, index and trigger moves with it.
  await adminPool.query(`ALTER SCHEMA ${from} RENAME TO ${prod}`);
  if (from === "public") await adminPool.query("CREATE SCHEMA public");
  const id = await insertWorkspace(w);
  await addSandbox(id, "prod", prod, w.origins);
  await migrateSandbox(prod, say);
  say(`Adopted schema ${from} as ${w.slug}/prod (${prod}); its write keys still work.`);
  const dev = schemaFor(w.slug, "dev");
  await addSandbox(id, "dev", dev, w.origins);
  await migrateSandbox(dev, say);
  if (!w.keepStarter) await removeStarter(dev);
  return issueKeys(w, "dev", dev);
}
