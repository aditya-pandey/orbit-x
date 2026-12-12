// Go live: get a hosted orbit experience ready for One App, then print the
// exact settings One App needs. Safe to run again: it only adds what is
// missing, and keeps keys that already work unless --new-keys is given.
//
//   node scripts/go-live.ts --url https://orbit-x.fly.dev --web-origin https://oneapp.example
//
// On Fly (the server's own secrets are already set there):
//   fly ssh console -C "sh -c 'cd /app && node scripts/go-live.ts --url https://orbit-x.fly.dev --web-origin https://oneapp.example'"
//
// What it does, in order:
//   1. Makes the workspace (default msil, "Maruti Suzuki India", Asia/Kolkata)
//      if it isn't there, with prod and dev sandboxes.
//   2. Lets One App's website call it (--web-origin, repeatable).
//   3. Applies the pack (signal types, apps, audiences...) to prod WITHOUT the
//      pack's keys: those are the predictable dev keys and must never work in
//      production.
//   4. Publishes the scoring method.
//   5. Gives every app that has no production key yet a new random key. Keys
//      are printed once; only their hashes are stored.
//   6. Prints the settings to paste into One App's server, web and phone builds.
//
// Options: --workspace, --name, --time-zone, --pack, --method, --new-keys,
// --allow-test (accept test traffic in prod; off by default).
// Plain node (no tsx) so it also runs inside the production image.

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { endAllPools, poolForSchema, runInSpace } from "../src/db.ts";
import { publishMethod, type Method } from "../src/ex/method.ts";
import { applyPack, type Pack } from "../src/packs.ts";
import { hashWriteKey } from "../src/schemas.ts";
import { findSpace, loadSpaces } from "../src/spaces.ts";
import { createWorkspace, schemaFor } from "../src/workspace-admin.ts";
import { controlPool } from "../src/db.ts";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const flags = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
const has = (name: string) => args.includes(`--${name}`);
const say = (line = "") => console.log(line);

// Which pack app feeds which One App setting.
const ONE_APP = {
  server: { source: "orbit-server", setting: "EXPERIENCE_SERVER_KEY" },
  web: { source: "orbit-web", setting: "VITE_EXPERIENCE_KEY" },
  mobile: { source: "orbit-mobile", setting: "EXPO_PUBLIC_EXPERIENCE_KEY" },
};

async function main(): Promise<void> {
  const url = flag("url")?.replace(/\/$/, "");
  if (!url || !/^https?:\/\/[^/]+$/.test(url)) {
    throw new Error("give the address orbit experience is served at, e.g. --url https://orbit-x.fly.dev (no path)");
  }
  if (url.startsWith("http://") && !/localhost|127\.0\.0\.1/.test(url)) say("Warning: --url is not https. Phones and browsers will refuse to send to it.");
  const slug = flag("workspace") ?? "msil";
  const name = flag("name") ?? "Maruti Suzuki India";
  const origins = flags("web-origin").map((o) => o.replace(/\/$/, ""));
  const pack = JSON.parse(await readFile(flag("pack") ?? "packs/msil-orbit.json", "utf8")) as Pack;
  const method = JSON.parse(await readFile(flag("method") ?? "methods/msil.json", "utf8")) as Method;
  if (!origins.length) say("No --web-origin given: One App's website will be refused until its address is added (Settings > Connected apps > Allowed websites).");

  // 1. The workspace.
  await loadSpaces();
  if (!findSpace(`${slug}/prod`)) {
    say(`Creating workspace ${slug} ("${name}")…`);
    await createWorkspace({
      slug, name, timeZone: flag("time-zone") ?? "Asia/Kolkata", currency: "INR",
      conversion: "task.completed", conversionLabel: "Tasks finished", retention: 395,
      allowTest: has("allow-test"), appUrl: "", origins,
    }, (line) => say(`  ${line}`));
    // createWorkspace adds a generic website and server app to prod. One App
    // brings its own (from the pack), so these would only sit there unused.
    const prod = poolForSchema(schemaFor(slug, "prod"));
    await prod.query("DELETE FROM sources WHERE id = ANY($1) AND NOT EXISTS (SELECT 1 FROM analytics_events e WHERE e.source_id = sources.id)", [[`${slug}-prod-web`, `${slug}-prod-server`]]);
    await loadSpaces();
  } else say(`Workspace ${slug} is already here; adding only what is missing.`);
  const space = findSpace(`${slug}/prod`);
  if (!space) throw new Error(`could not find ${slug}/prod after creating it`);

  // 2. One App's website may call it.
  for (const origin of origins) {
    const res = await controlPool.query(
      `INSERT INTO allowed_origins (sandbox_id, origin)
       SELECT s.id, $3 FROM sandboxes s JOIN workspaces w ON w.id = s.workspace_id WHERE w.slug = $1 AND s.name = $2
       ON CONFLICT DO NOTHING`,
      [slug, "prod", origin],
    );
    say(res.rowCount ? `Allowed website: ${origin}` : `Allowed website already: ${origin}`);
  }

  const issued = new Map<string, string>();
  await runInSpace(space, async () => {
    // 3. The pack, without its dev keys.
    const devKeys = new Map((pack.sources ?? []).map((s) => [s.id, s.writeKey]));
    const result = await applyPack({ ...pack, sources: (pack.sources ?? []).map(({ writeKey: _dev, ...rest }) => rest) });
    say(result.summary);

    // 4. The scoring method.
    say(`Scoring method ${method.version}: ${await publishMethod(method, "go-live")}`);

    // 5. A production key for every app that lacks one.
    const db = poolForSchema(space.schema);
    for (const src of pack.sources ?? []) {
      const row = (await db.query<{ kind: string; write_key_hash: string }>("SELECT kind, write_key_hash FROM sources WHERE id = $1", [src.id])).rows[0];
      if (!row) continue;
      const dev = devKeys.get(src.id);
      const needsKey = has("new-keys") || row.write_key_hash.startsWith("no-key-") || (dev !== undefined && row.write_key_hash === hashWriteKey(dev));
      if (!needsKey) continue;
      const key = `orb_${row.kind}_${randomBytes(18).toString("base64url")}`;
      await db.query("UPDATE sources SET write_key_hash = $2, active = true WHERE id = $1", [src.id, hashWriteKey(key)]);
      issued.set(src.id, key);
    }
  });

  // 6. What One App needs.
  const keyFor = (id: string) => issued.get(id) ?? "<the key you saved last time; run again with --new-keys to replace it>";
  say();
  say("================ Paste into One App ================");
  say();
  say("# One App server (apps/bff, Fly or Render secrets)");
  say("ADAPTER_EXPERIENCE=http");
  say(`EXPERIENCE_URL=${url}`);
  say(`${ONE_APP.server.setting}=${keyFor(ONE_APP.server.source)}`);
  say();
  say("# One App website (apps/web). Read when the site is BUILT: rebuild after setting.");
  say(`VITE_EXPERIENCE_URL=${url}/collect`);
  say(`${ONE_APP.web.setting}=${keyFor(ONE_APP.web.source)}`);
  say();
  say("# One App phone app (apps/mobile, EAS env). Read when the app is BUILT: new build or update.");
  say(`EXPO_PUBLIC_EXPERIENCE_URL=${url}`);
  say(`${ONE_APP.mobile.setting}=${keyFor(ONE_APP.mobile.source)}`);
  const others = [...issued.keys()].filter((id) => !Object.values(ONE_APP).some((a) => a.source === id));
  if (others.length) {
    say();
    say("# Other apps in the pack, for later");
    for (const id of others) say(`# ${id}: ${issued.get(id)}`);
  }
  say();
  say("====================================================");
  if (issued.size) say("These keys are shown only now. Keep them in the team's password manager; only their hashes are stored.");
  say(`Then open ${url}/app/signals, choose Live: each app should say "Sending" within a minute of being used.`);
}

main()
  .catch((err) => {
    console.error("Go-live stopped:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
