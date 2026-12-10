// Creates and manages workspaces (Adobe: organizations) and their sandboxes.
// Only the platform owner runs this; an admin page arrives in phase A2.
//
//   npm run workspace -- list
//   npm run workspace -- create my-shop "My Shop" --time-zone Europe/London --origin https://shop.example
//   npm run workspace -- adopt club "Probably Fine Cricket Club" --from public --settings-from .env
//   npm run workspace -- set club time_zone=Asia/Kolkata primary_conversion_event=order.completed
//   npm run workspace -- origin club/dev http://localhost:3001
//
// create: makes the workspace with a "prod" and a "dev" sandbox, each its own
//   schema, migrated, with a web and a server write key (printed once).
// adopt: turns an existing schema (e.g. the old single-workspace "public")
//   into the workspace's prod sandbox, without copying anything, and adds an
//   empty dev sandbox.
// Options: --time-zone, --currency, --conversion, --conversion-label,
//   --retention, --allow-test, --app-url, --origin (repeatable),
//   --keep-starter (keep the demo audiences, offers and journeys the
//   migrations add), --demo-site-key (keep the demo club site's key in
//   prod), --dev-keys (predictable keys, local testing only),
//   --settings-from <env file> (read the old .env settings).

import { readFileSync } from "node:fs";
import dotenv from "dotenv";
import { controlPool, endAllPools } from "../src/db.ts";
import { adoptWorkspace, createWorkspace, type IssuedKey, type NewWorkspace } from "../src/workspace-admin.ts";

const SETTING_COLUMNS: Record<string, string> = {
  name: "name", time_zone: "time_zone", currency: "currency", retention_days: "retention_days",
  primary_conversion_event: "primary_conversion_event", primary_conversion_label: "primary_conversion_label",
  allow_test_traffic: "allow_test_traffic", app_url: "app_url",
};

const args = process.argv.slice(2);
const command = args[0];
const say = (line: string) => console.log(line);

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
function flags(name: string): string[] {
  return args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
}
const has = (name: string) => args.includes(`--${name}`);

// Settings from the command line, or from an old .env file (its DATABASE_URL is ignored).
function workspaceFromArgs(slug: string, name: string): NewWorkspace {
  const fromFile = flag("settings-from");
  const env = fromFile ? dotenv.parse(readFileSync(fromFile)) : {};
  const origins = [...flags("origin"), ...(env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)];
  return {
    slug,
    name,
    timeZone: flag("time-zone") ?? env.REPORT_TIME_ZONE ?? "UTC",
    currency: flag("currency") ?? "GBP",
    conversion: flag("conversion") ?? env.PRIMARY_CONVERSION_EVENT ?? (fromFile ? "booking.button_clicked" : "order.completed"),
    conversionLabel: flag("conversion-label") ?? env.PRIMARY_CONVERSION_LABEL ?? (fromFile ? "Bookings" : "Conversions"),
    retention: Number(flag("retention") ?? env.RETENTION_DAYS ?? 395),
    allowTest: has("allow-test") || env.ALLOW_TEST_TRAFFIC === "true" || (fromFile !== undefined && env.ALLOW_TEST_TRAFFIC === undefined),
    appUrl: flag("app-url") ?? env.WORKSPACE_APP_URL ?? "",
    origins: [...new Set(origins)],
    keepStarter: has("keep-starter"),
    demoSiteKey: has("demo-site-key"),
    devKeys: has("dev-keys"),
  };
}

function printKeys(keys: IssuedKey[]): void {
  for (const k of keys) say(`  ${k.sandbox} ${k.kind} key: ${k.key}`);
  say("Keys are shown only now. Keep them somewhere safe; only their hashes are stored.");
}

async function create(slug: string, name: string): Promise<void> {
  const { keys } = await createWorkspace(workspaceFromArgs(slug, name), say);
  say(`Created workspace ${slug} ("${name}") with prod and dev sandboxes`);
  printKeys(keys);
}

async function adopt(slug: string, name: string): Promise<void> {
  printKeys(await adoptWorkspace(workspaceFromArgs(slug, name), flag("from") ?? "", say));
}

async function list(): Promise<void> {
  const rows = (await controlPool.query<{ slug: string; name: string; sandbox: string; schema_name: string; time_zone: string; origins: string | null }>(
    `SELECT w.slug, w.name, s.name AS sandbox, s.schema_name, w.time_zone,
            string_agg(o.origin, ', ') AS origins
     FROM workspaces w JOIN sandboxes s ON s.workspace_id = w.id
     LEFT JOIN allowed_origins o ON o.sandbox_id = s.id
     GROUP BY w.slug, w.name, s.name, s.schema_name, w.time_zone, w.created_at
     ORDER BY w.created_at, s.name DESC`,
  )).rows;
  if (!rows.length) say("No workspaces yet.");
  for (const r of rows) say(`${r.slug}/${r.sandbox}  ${r.name}  schema=${r.schema_name}  tz=${r.time_zone}  sites=${r.origins ?? "none"}`);
}

async function set(slug: string, pairs: string[]): Promise<void> {
  for (const pair of pairs) {
    const [key, ...rest] = pair.split("=");
    const column = SETTING_COLUMNS[key ?? ""];
    if (!column) throw new Error(`unknown setting ${key}; one of: ${Object.keys(SETTING_COLUMNS).join(", ")}`);
    const res = await controlPool.query(`UPDATE workspaces SET ${column} = $2 WHERE slug = $1`, [slug, rest.join("=")]);
    if (!res.rowCount) throw new Error(`no workspace ${slug}`);
    say(`${slug}: ${key} = ${rest.join("=")}`);
  }
}

async function origin(ref: string, url: string): Promise<void> {
  const [slug, sandbox = "prod"] = ref.split("/");
  const res = await controlPool.query(
    `INSERT INTO allowed_origins (sandbox_id, origin)
     SELECT s.id, $3 FROM sandboxes s JOIN workspaces w ON w.id = s.workspace_id WHERE w.slug = $1 AND s.name = $2
     ON CONFLICT DO NOTHING`,
    [slug, sandbox, url],
  );
  say(res.rowCount ? `${ref} may now be called from ${url}` : `nothing changed (unknown ${ref}, or already allowed)`);
}

async function main(): Promise<void> {
  if (command === "list") return list();
  if (command === "create" && args[1] && args[2]) return create(args[1], args[2]);
  if (command === "adopt" && args[1] && args[2]) return adopt(args[1], args[2]);
  if (command === "set" && args[1]) return set(args[1], args.slice(2));
  if (command === "origin" && args[1] && args[2]) return origin(args[1], args[2]);
  throw new Error('usage: npm run workspace -- list | create <slug> "<Name>" [options] | adopt <slug> "<Name>" --from <schema> | set <slug> key=value | origin <slug>/<sandbox> <url>');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
