// Flow, the EX score, from the command line.
//   npm run ex -- method methods/msil.json --space msil/prod   publish a scoring method
//   npm run ex -- demo --space msil/demo                       fill the demo sandbox with synthetic data
//   npm run ex -- score --space msil/demo                      print the current Flow

import { readFile } from "node:fs/promises";
import { endAllPools, pool } from "../src/db.ts";
import { publishMethod, type Method } from "../src/ex/method.ts";
import { seedDemo } from "../src/ex/demo.ts";
import { indexReport } from "../src/ex/report.ts";
import { refreshProfiles } from "../src/profiles.ts";
import { evaluateSegments } from "../src/segments.ts";
import { inSpaceFromArgs } from "./space-arg.ts";

const log = { info: () => {}, error: (m: string) => console.error(m) };

async function main(): Promise<void> {
  const [command, file] = process.argv.slice(2);
  if (command === "method" && file && !file.startsWith("--")) {
    const method = JSON.parse(await readFile(file, "utf8")) as Method;
    console.log(`Method ${method.version}: ${await publishMethod(method, `from ${file}`)}`);
  } else if (command === "demo") {
    const made = await seedDemo();
    console.log(`Synthetic data: ${made.people} people, ${made.runs} task runs, ${made.events} events`);
    await pool.query("ANALYZE events");
    console.log(`Rebuilt in ${await refreshProfiles()} ms`);
    await evaluateSegments(log);
  } else if (command === "score") {
    const report = await indexReport({ days: 28, end: null, filter: {} });
    if (!report || report.hidden) return console.log("No score: no method, or too few people.");
    const show = (n: number | null) => (n === null ? "  –" : n.toFixed(1).padStart(5));
    const i = report.index;
    console.log(`Flow ${show(i.score)}%  (Delivery ${show(i.delivery)}%, Ease ${show(i.ease)}%, ${report.moments} moments${i.belowFloor.length ? `, below the floor: ${i.belowFloor.join(", ")}` : ""})`);
    if (i.stages) console.log(`Lost at  F ${i.stages.F.lost}  L ${i.stages.L.lost}  O ${i.stages.O.lost}  W ${i.stages.W.lost}  unhappy ${i.stages.word.lost}`);
    for (const j of report.journeys) console.log(`${show(j.score)}  ${j.name}${j.critical ? " *" : ""}  ${j.moments ?? "–"} moments`);
    for (const f of report.friction) console.log(`+${f.gain.toFixed(1)}  ${f.transaction}: ${f.kind}`);
  } else throw new Error("usage: npm run ex -- method <file> | demo | score   --space <workspace>/<sandbox>");
}

inSpaceFromArgs(() => main())
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => endAllPools());
