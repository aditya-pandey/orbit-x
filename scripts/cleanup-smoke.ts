// Removes what older smoke runs left behind in a local database: journeys,
// offers, spots and audiences whose names mark them as smoke-test items.
// (Smoke runs now clean up after themselves; this clears the backlog.)
//
// Lists only, unless you add --apply:
//   npm run cleanup-smoke -- --space club/prod
//   npm run cleanup-smoke -- --space club/prod --apply
//
// It never touches events. The smoke.* event types and smoke-* sources are
// reused by every run, so they stay. Refuses to run with NODE_ENV=production.

import { endAllPools, pool } from "../src/db.ts";
import { inSpaceFromArgs } from "./space-arg.ts";

if (process.env.NODE_ENV === "production") throw new Error("cleanup-smoke is for local databases only");
const apply = process.argv.includes("--apply");

// Names smoke gives things: "smoke A 1a2b3c", "Smoke Offer 1a2b3c", "smoke-slot-1a2b3c"...
const JOURNEYS_SQL = "SELECT id, name, status FROM journeys WHERE name ~* '^smoke ' ORDER BY name";
const OFFERS_SQL = "SELECT id, name FROM offers WHERE name ~ '^Smoke ' ORDER BY name";
const PLACEMENTS_SQL = "SELECT key FROM placements WHERE key ~ '^smoke-(slot|spot)-' ORDER BY key";
const SEGMENTS_SQL = "SELECT id, name FROM segments WHERE name ~ '^Smoke ' ORDER BY name";

async function main(): Promise<void> {
  const [journeys, offers, placements, segments] = await Promise.all([
    pool.query<{ id: string; name: string; status: string }>(JOURNEYS_SQL),
    pool.query<{ id: string; name: string }>(OFFERS_SQL),
    pool.query<{ key: string }>(PLACEMENTS_SQL),
    pool.query<{ id: string; name: string }>(SEGMENTS_SQL),
  ]);
  const show = (title: string, items: string[]) => {
    console.log(`${title}: ${items.length}`);
    for (const item of items) console.log(`  - ${item}`);
  };
  show("Journeys", journeys.rows.map((j) => `${j.name} (${j.status})`));
  show("Offers", offers.rows.map((o) => o.name));
  show("Spots", placements.rows.map((p) => p.key));
  show("Audiences", segments.rows.map((s) => s.name));

  if (!apply) {
    console.log("\nNothing deleted. Run again with --apply to delete these.");
    return;
  }

  // One transaction: all of it goes, or none of it.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Journeys first (their runs, log and journey offers go with them).
    await client.query("DELETE FROM journeys WHERE id = ANY ($1)", [journeys.rows.map((j) => j.id)]);
    await client.query("DELETE FROM offers WHERE id = ANY ($1)", [offers.rows.map((o) => o.id)]);
    // Spots and audiences only if nothing else still uses them.
    const spots = await client.query(
      "DELETE FROM placements p WHERE p.key = ANY ($1) AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.placement = p.key)",
      [placements.rows.map((p) => p.key)],
    );
    const audiences = await client.query(
      `DELETE FROM segments s WHERE s.id = ANY ($1)
         AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.segment_id = s.id)
         AND NOT EXISTS (SELECT 1 FROM journeys j WHERE j.entry_segment_id = s.id OR j.steps::text LIKE '%' || s.id::text || '%')`,
      [segments.rows.map((s) => s.id)],
    );
    await client.query("COMMIT");
    console.log(`\nDeleted ${journeys.rowCount} journeys, ${offers.rowCount} offers, ${spots.rowCount} spots, ${audiences.rowCount} audiences.`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

inSpaceFromArgs(() => main())
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
