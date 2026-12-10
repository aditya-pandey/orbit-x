// Lets a command-line script run inside one workspace sandbox, chosen with
// --space <workspace>/<sandbox>, e.g. --space club/prod. Every pool.query in
// the script then reads and writes that sandbox only (see src/db.ts).

import { runInSpace, type Space } from "../src/db.ts";
import { allSpaces, findSpace, loadSpaces } from "../src/spaces.ts";

export async function inSpaceFromArgs<T>(fn: (space: Space) => Promise<T>): Promise<T> {
  const i = process.argv.indexOf("--space");
  const ref = i >= 0 ? process.argv[i + 1] : undefined;
  await loadSpaces();
  const space = findSpace(ref);
  if (!space) {
    const known = allSpaces().map((s) => `${s.workspaceSlug}/${s.sandbox}`).join(", ") || "none yet";
    throw new Error(`choose a workspace with --space <workspace>/<sandbox> (known: ${known})`);
  }
  console.log(`Working in ${space.workspaceName} · ${space.sandbox} (${space.schema})`);
  return runInSpace(space, () => fn(space));
}
