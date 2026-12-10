// Configures a workspace sandbox from a JSON pack file (src/packs.ts):
// event types, write keys, audiences, spots, offers and journeys.
// Usage: npm run configure -- /path/to/pack.json --space <workspace>/<sandbox>

import { readFile } from "node:fs/promises";
import { endAllPools } from "../src/db.ts";
import { applyPack, type Pack } from "../src/packs.ts";
import { inSpaceFromArgs } from "./space-arg.ts";

async function main(): Promise<void> {
  const packPath = process.argv[2];
  if (!packPath || packPath.startsWith("--")) throw new Error("Usage: npm run configure -- <path-to-pack.json> --space <workspace>/<sandbox>");
  const pack = JSON.parse(await readFile(packPath, "utf8")) as Pack;
  const result = await applyPack(pack);
  for (const note of result.notes) console.log(note);
  console.log(result.summary);
}

inSpaceFromArgs(() => main())
  .catch((err) => {
    console.error("Configure failed:", err);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
