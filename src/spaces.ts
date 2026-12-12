// Spaces: every sandbox of every workspace, loaded from the control area and
// kept fresh. A request finds its space here, by the write key it carries
// (websites, apps, servers) or by the console's chosen workspace (a cookie
// or the X-Orbit-Space header), and then runs inside it (see db.ts).
//
// Each space also has its own event-type registry (src/schemas.ts). One
// listening connection hears two messages from Postgres:
//   orbit_spaces   a workspace, sandbox or allowed website changed: reload all
//   orbit_schemas  a sandbox's event types or sources changed: reload that one

import pg from "pg";
import { controlPool, runInSpace, type Space } from "./db.ts";
import { loadSchemaRegistry, findSourceInSchema, dropRegistry, type RegisteredSource } from "./schemas.ts";
import { loadUsers } from "./users.ts";

type Log = { info: (message: string) => void; error: (message: string) => void };

type SpaceRow = {
  workspace_id: string; slug: string; name: string; time_zone: string; currency: string;
  retention_days: number; primary_conversion_event: string; primary_conversion_label: string;
  allow_test_traffic: boolean; app_url: string;
  shift_windows: Record<string, [string, string]> | null;
  features: { commerce?: boolean; employeeExperience?: boolean; individualAccess?: boolean } | null;
  sandbox_id: string; sandbox: string; schema_name: string;
  origins: string[];
};

const SPACES_SQL = `
  SELECT w.id AS workspace_id, w.slug, w.name, w.time_zone, w.currency, w.retention_days,
         w.primary_conversion_event, w.primary_conversion_label, w.allow_test_traffic, w.app_url,
         w.shift_windows, w.features,
         s.id AS sandbox_id, s.name AS sandbox, s.schema_name,
         COALESCE(array_agg(o.origin) FILTER (WHERE o.origin IS NOT NULL), '{}') AS origins
  FROM workspaces w
  JOIN sandboxes s ON s.workspace_id = w.id
  LEFT JOIN allowed_origins o ON o.sandbox_id = s.id
  GROUP BY w.id, s.id
  ORDER BY w.created_at, w.slug, (s.name = 'prod') DESC, s.name`;

let spaces: Space[] = [];
let originsBySchema = new Map<string, string[]>();

export async function loadSpaces(): Promise<void> {
  const rows = (await controlPool.query<SpaceRow>(SPACES_SQL)).rows;
  const next: Space[] = rows.map((r) => ({
    workspaceId: r.workspace_id,
    workspaceSlug: r.slug,
    workspaceName: r.name,
    sandbox: r.sandbox,
    sandboxId: r.sandbox_id,
    schema: r.schema_name,
    settings: {
      timeZone: r.time_zone,
      currency: r.currency,
      retentionDays: r.retention_days,
      primaryConversionEvent: r.primary_conversion_event,
      primaryConversionLabel: r.primary_conversion_label,
      allowTestTraffic: r.allow_test_traffic,
      appUrl: r.app_url,
      shiftWindows: r.shift_windows ?? { A: ["06:00", "14:30"], B: ["14:00", "22:30"], C: ["22:00", "06:30"], G: ["08:30", "17:15"] },
      features: {
        commerce: r.features?.commerce === true,
        employeeExperience: r.features?.employeeExperience !== false,
        // Off unless set from the command line: see src/ex/guard.ts.
        individualAccess: r.features?.individualAccess === true,
      },
    },
  }));
  // Each space's event types and write keys, read from its own schema.
  await Promise.all(next.map((space) => runInSpace(space, () => loadSchemaRegistry())));
  const gone = spaces.filter((old) => !next.some((s) => s.schema === old.schema));
  for (const old of gone) dropRegistry(old.schema);
  spaces = next;
  originsBySchema = new Map(rows.map((r) => [r.schema_name, r.origins]));
}

export function allSpaces(): Space[] {
  return spaces;
}

// "club/prod" → that space.
export function findSpace(ref: string | undefined | null): Space | undefined {
  if (!ref) return undefined;
  const [slug, sandbox = "prod"] = ref.split("/");
  return spaces.find((s) => s.workspaceSlug === slug && s.sandbox === sandbox);
}

// The space a console opens in when none is chosen: the first workspace's prod.
export function defaultSpace(): Space | undefined {
  return spaces.find((s) => s.sandbox === "prod") ?? spaces[0];
}

// The space a write key belongs to, and the source it names. Keys are unique
// per sandbox; a key is only ever looked up by its SHA-256 hash.
// A key found in two sandboxes is refused rather than guessed: it could
// otherwise send one company's data into another's workspace.
export function findSpaceByKey(rawKey: string | undefined | null): { space: Space; source: RegisteredSource } | null {
  if (!rawKey) return null;
  let found: { space: Space; source: RegisteredSource } | null = null;
  for (const space of spaces) {
    const source = findSourceInSchema(space.schema, rawKey);
    if (!source) continue;
    if (found) {
      console.error(`write key "${source.id}" exists in ${found.space.schema} and ${space.schema}; refusing it`);
      return null;
    }
    found = { space, source };
  }
  return found;
}

// Websites allowed to call this space from a browser.
export function originsFor(space: Space): string[] {
  return originsBySchema.get(space.schema) ?? [];
}

// Every allowed website across all spaces (for the browser's preflight, which
// arrives before we know the key).
export function anyOriginAllowed(origin: string): boolean {
  for (const list of originsBySchema.values()) if (list.includes(origin)) return true;
  return false;
}

// Runs fn once inside every space, one after another; one space failing
// doesn't stop the others.
export async function forEachSpace(log: Log, label: string, fn: (space: Space) => Promise<unknown>): Promise<void> {
  for (const space of spaces) {
    try {
      await runInSpace(space, () => fn(space));
    } catch (error) {
      log.error(`${label} failed in ${space.workspaceSlug}/${space.sandbox}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// One connection kept open to hear Postgres's change messages (LISTEN needs
// its own client, not a pooled one). Reconnects if it drops, and reloads in
// case it missed something.
export async function listenForChanges(log: Log): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const timers = new Map<string, NodeJS.Timeout>();
  // A pack can change many things in a row: reload once, shortly after.
  const soon = (key: string, task: () => Promise<void>) => {
    const t = timers.get(key);
    if (t) clearTimeout(t);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      task().catch((error) => log.error(`reload failed: ${error instanceof Error ? error.message : String(error)}`));
    }, 200));
  };
  const reconnect = () => {
    client.removeAllListeners();
    client.end().catch(() => {});
    setTimeout(() => {
      listenForChanges(log).catch((error) => log.error(`change listener: ${error instanceof Error ? error.message : String(error)}`));
    }, 5000);
  };
  client.on("error", (error) => {
    log.error(`change listener lost its connection: ${error.message}`);
    reconnect();
  });
  client.on("notification", (message) => {
    if (message.channel === "orbit_spaces") {
      // Workspaces, sandboxes, websites, users or memberships changed.
      soon("spaces", async () => {
        await Promise.all([loadSpaces(), loadUsers()]);
        log.info(`workspaces and users reloaded (${spaces.length} sandboxes)`);
      });
      return;
    }
    const space = spaces.find((s) => s.schema === message.payload);
    if (space) {
      soon(space.schema, async () => {
        await runInSpace(space, () => loadSchemaRegistry());
        log.info(`event types reloaded for ${space.workspaceSlug}/${space.sandbox}`);
      });
    }
  });
  await client.connect();
  await client.query("LISTEN orbit_spaces");
  await client.query("LISTEN orbit_schemas");
  await Promise.all([loadSpaces(), loadUsers()]);
}
