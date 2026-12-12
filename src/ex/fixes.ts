// Did it work? Each fix compares its task before it started with now: the
// four weeks before, against the latest four weeks since. It says the score
// changed after the fix, not because of it; other things change too.

import { pool } from "../db.ts";
import { DIMENSIONS, liveMethod, type Dimension, type Method, type Transaction } from "./method.ts";
import { scoreTransaction, type Instance } from "./score.ts";
import { answer, average, byTask, compare, DAY, isSynthetic, metricsOf, priorFor, publicMethod, within, type Measure } from "./report.ts";

const WINDOW = 28 * DAY;
export type Fix = { id: string; task: string; dimension: Dimension; how: "nudge" | "process"; startedAt: Date; endedAt: Date | null };

const COLUMNS = `id, task, dimension, how, started_at AS "startedAt", ended_at AS "endedAt"`;

// The measure a fix is meant to move, and whether a fall is good news.
function measured(rows: Instance[], dimension: Dimension, method: Method): Measure {
  const m = metricsOf(rows, method);
  switch (dimension) {
    case "effort": return average(rows.map((r) => r.steps), method);
    case "completion": return m.success;
    case "speed": return m.turnaround;
    case "reliability": return m.errors;
    case "continuity": return average(rows.map((r) => r.switches), method);
    case "sentiment": return m.satisfaction;
    default: return null; // the group gap is judged by the whole score
  }
}
const FALL_IS_GOOD = new Set<Dimension>(["effort", "speed", "reliability", "continuity"]);

export async function fixesReport() {
  const method = await liveMethod();
  if (!method) return null;
  const { rows: fixes } = await pool.query<Fix>(`SELECT ${COLUMNS} FROM ex_fixes ORDER BY ended_at IS NOT NULL, started_at DESC LIMIT 100`);
  const known = new Map<string, { t: Transaction; journeyId: string; journey: string }>();
  for (const j of method.journeys) for (const t of j.transactions) known.set(t.task, { t, journeyId: j.id, journey: j.name });

  const found = await Promise.all(fixes.filter((f) => known.has(f.task)).map(async (fix) => {
    const { t, journeyId, journey } = known.get(fix.task)!;
    const start = fix.startedAt.getTime();
    const compared = await answer(`fix|${fix.task}|${fix.dimension}|${start}`, (all) => {
      const now = Date.now();
      const prior = priorFor(method.journeys.find((j) => j.id === journeyId)!, byTask(all));
      const mine = all.filter((r) => r.task === fix.task);
      const score = (from: number, to: number, resamples = 200) => scoreTransaction(within(mine, from, to), t, method, prior, { resamples }).result;
      const before = score(start - WINDOW, start), after = score(Math.max(start, now - WINDOW), Infinity);
      const early = after.dims[fix.dimension].score === null;
      const was = measured(within(mine, start - WINDOW, start), fix.dimension, method), is = measured(within(mine, Math.max(start, now - WINDOW), Infinity), fix.dimension, method);
      const whole = compare(after, before);
      const moved = was && is ? (is.value - was.value) * (FALL_IS_GOOD.has(fix.dimension) ? -1 : 1) : whole?.diff ?? null;
      const clear = was && is ? Math.abs(is.value - was.value) > Math.hypot(is.noise, was.noise) : whole?.clear ?? false;
      return {
        before, after,
        // Judged on the measure the fix is about: better or worse only when it
        // moved by more than chance would give.
        result: early ? "collecting" as const : moved === null || !clear ? "same" as const : moved > 0 ? "better" as const : "worse" as const,
        early, collected: after.dims[fix.dimension].n, needs: method.nMin,
        weeks: Array.from({ length: 16 }, (_, i) => {
          const end = now - (15 - i) * 7 * DAY;
          return { end: new Date(end).toISOString(), value: score(end - WINDOW, end, 0).dims[fix.dimension].value };
        }),
      };
    });
    return {
      ...fix, name: t.name, system: t.system, journeyId, journey,
      targets: { steps: t.steps, minutes: t.minutes, hours: t.hours, switches: t.switches, ...method.floors }, ...compared!,
    };
  }));
  return { synthetic: isSynthetic(), method: publicMethod(method), fixes: found };
}

// What is wrong with a new fix, or null.
export async function fixProblem(body: { task?: unknown; dimension?: unknown; how?: unknown }): Promise<string | null> {
  const method = await liveMethod();
  if (!method?.journeys.some((j) => j.transactions.some((t) => t.task === body.task))) return "task must be one the method scores";
  if (!DIMENSIONS.includes(body.dimension as Dimension)) return `dimension must be one of ${DIMENSIONS.join(", ")}`;
  if (body.how !== "nudge" && body.how !== "process") return "how must be nudge or process";
  return null;
}

// Starting the same fix twice returns the one already open.
export async function startFix(task: string, dimension: string, how: string): Promise<{ fix: Fix; created: boolean }> {
  const made = await pool.query<Fix>(
    `INSERT INTO ex_fixes (task, dimension, how) VALUES ($1, $2, $3) ON CONFLICT (task, dimension) WHERE ended_at IS NULL DO NOTHING RETURNING ${COLUMNS}`, [task, dimension, how]);
  if (made.rows[0]) return { fix: made.rows[0], created: true };
  const open = await pool.query<Fix>(`SELECT ${COLUMNS} FROM ex_fixes WHERE task = $1 AND dimension = $2 AND ended_at IS NULL`, [task, dimension]);
  return { fix: open.rows[0]!, created: false };
}
export async function endFix(id: string): Promise<boolean> {
  return (await pool.query("UPDATE ex_fixes SET ended_at = now() WHERE id = $1 AND ended_at IS NULL", [id])).rowCount === 1;
}
export async function removeFix(id: string): Promise<boolean> {
  return (await pool.query("DELETE FROM ex_fixes WHERE id = $1", [id])).rowCount === 1;
}
