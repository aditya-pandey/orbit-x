// Brings the database up to date: the control area, then every workspace
// sandbox's own schema (see src/migrator.ts). Run with: npm run migrate

import { endAllPools } from "./db.ts";
import { migrateEverything } from "./migrator.ts";

migrateEverything((line) => console.log(line))
  .catch((error: unknown) => {
    console.error("Migration failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  // Close the pools so the process can exit instead of waiting on open connections.
  .finally(() => endAllPools());
