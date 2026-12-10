// Rebuilds the saved profiles by hand from the event log. Useful after
// changing the identity rule, or to prove profiles can be thrown away and
// rebuilt at any time. Run: npm run profiles -- --space club/prod

import { endAllPools, pool } from "../src/db.ts";
import { inSpaceFromArgs } from "./space-arg.ts";
import { refreshProfiles } from "../src/profiles.ts";

async function main(): Promise<void> {
  const ms = await refreshProfiles();
  const result = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM profiles");
  console.log(`rebuilt ${result.rows[0]?.count ?? 0} profiles in ${ms} ms`);
}

inSpaceFromArgs(() => main())
  .catch((error: unknown) => {
    console.error("Profile rebuild failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
