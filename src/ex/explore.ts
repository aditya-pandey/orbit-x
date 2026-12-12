// Explore: build your own table or chart. Pick a dimension for the rows
// (and, if you like, a second to break each row down), the metrics to show,
// and conditions to filter by. Works on the same task runs as every other
// page, under the same rules:
//
//   - A row about fewer than 10 people shows no numbers.
//   - When a row is hidden, the next smallest may be hidden too, so that the
//     hidden rows together hold at least 10 people. Otherwise the total minus
//     the rows shown would give the small group away.
//   - A measure is a result from 30 readings. From 5 to 29 it is shown as a
//     hint, marked "few readings"; below 5 it is blank, never zero.
//   - Filters that leave, or leave out, fewer than 10 people are refused.
//
// Each row carries its own totals. With a breakdown, its parts sit under it,
// as in a Freeform table in Analysis Workspace (Adobe), with segments.

import type { Method } from "./method.ts";
import { average, answer, metricsOf, priorFor, byTask, within } from "./report.ts";
import { scoreTransaction, type FilterKey, type Instance } from "./score.ts";
import { DAY, matches, type Scope } from "./scope.ts";
import { currentSpace } from "../db.ts";

type Dimension = { key: string; name: string; about: string; of: (r: Instance) => string | null };
type Metric = { key: string; name: string; about: string; unit: string; of: (rows: Instance[], method: Method) => number | null };

// The local calendar day, hour and weekday of a moment, in the workspace's time zone.
function localParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", weekday: "short" }).formatToParts(at).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekday: parts.weekday as string };
}
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// The Monday a day falls in, as YYYY-MM-DD.
function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function catalogue(method: Method) {
  const tz = currentSpace().settings.timeZone;
  const journeyOf = new Map(method.journeys.flatMap((j) => j.transactions.map((t) => [t.task, j.id] as const)));
  const group = (key: FilterKey, name: string, about: string): Dimension => ({ key, name, about, of: (r) => (r[key] === "unknown" ? null : r[key]) });
  const dimensions: Dimension[] = [
    { key: "task", name: "Task", about: "What people were trying to do", of: (r) => r.task },
    { key: "journey", name: "Journey", about: "The group of tasks a task belongs to", of: (r) => journeyOf.get(r.task) ?? null },
    group("persona", "Worker type", "Shopfloor, office, manager and so on"),
    group("location", "Location", "The plant or office"),
    group("shift", "Shift", "Shift A, B, C or general"),
    group("grade", "Grade", "Job grade"),
    group("language", "Language", "The app's language"),
    group("channel", "Device", "Web, phone or kiosk"),
    { key: "week", name: "Week", about: "The week the task started, from Monday", of: (r) => mondayOf(localParts(r.at, tz).day) },
    { key: "weekday", name: "Day of week", about: "Monday to Sunday", of: (r) => localParts(r.at, tz).weekday },
    { key: "hour", name: "Hour of day", about: "When the task started, local time", of: (r) => String(localParts(r.at, tz).hour).padStart(2, "0") },
    { key: "result", name: "Result", about: "Finished, stopped part way, or still open", of: (r) => (r.completed ? "finished" : r.abandoned ? "stopped" : "open") },
    { key: "step", name: "Step where stopped", about: "For tasks not finished: the last step reached", of: (r) => (r.abandoned && r.atStep ? r.atStep : null) },
  ];
  const share = (pick: (rows: Instance[]) => Instance[], hit: (r: Instance) => boolean) => (rows: Instance[], m: Method) => {
    const of = pick(rows);
    return of.length < m.nMin ? null : (100 * of.filter(hit).length) / of.length;
  };
  const metrics: Metric[] = [
    { key: "tasks", name: "Tasks", unit: "count", about: "Times someone started a task", of: (rows) => rows.length },
    { key: "people", name: "People", unit: "count", about: "Different people", of: (rows) => new Set(rows.map((r) => r.person)).size },
    { key: "score", name: "Score", unit: "score", about: "0 to 100 against the targets, weighted by tasks", of: (rows, m) => scoreOf(rows, m) },
    { key: "success", name: "Success rate", unit: "percent", about: "Finished, and not sent back or rejected", of: (rows, m) => metricsOf(rows, m).success?.value ?? null },
    { key: "dropoff", name: "Drop-off rate", unit: "percent", about: "Stopped part way", of: share((rows) => rows, (r) => r.abandoned) },
    { key: "minutes", name: "Avg. time", unit: "minutes", about: "Active time to finish", of: (rows, m) => metricsOf(rows, m).minutes?.value ?? null },
    { key: "steps", name: "Avg. steps", unit: "steps", about: "Taps to finish", of: (rows, m) => average(rows.filter((r) => r.completed).map((r) => r.steps), m)?.value ?? null },
    { key: "turnaround", name: "Turnaround", unit: "hours", about: "Request to decision. 3 in 4 are answered within this", of: (rows, m) => metricsOf(rows, m).turnaround?.value ?? null },
    { key: "errors", name: "Error rate", unit: "percent", about: "Tasks where an error was shown", of: (rows, m) => metricsOf(rows, m).errors?.value ?? null },
    { key: "satisfaction", name: "Satisfaction", unit: "percent", about: "Said yes when asked if it went smoothly", of: (rows, m) => metricsOf(rows, m).satisfaction?.value ?? null },
  ];
  return { dimensions, metrics };
}

// The score of any set of runs: each task scored on its own runs, then
// averaged by how many runs each has, as a journey is.
function scoreOf(rows: Instance[], method: Method): number | null {
  const tasks = byTask(rows);
  let sum = 0, n = 0;
  for (const journey of method.journeys) {
    const prior = priorFor(journey, tasks);
    for (const t of journey.transactions) {
      const { result } = scoreTransaction(tasks.get(t.task) ?? [], t, method, prior, { inclusion: false });
      if (result.score !== null && result.n) { sum += result.score * result.n; n += result.n; }
    }
  }
  return n ? sum / n : null;
}

export type Rule = { by: string; values: string[] };
export type Ask = { rows: string; by: string | null; metrics: string[]; where: Rule[] };

export function askProblem(ask: Ask, method: Method): string | null {
  const { dimensions, metrics } = catalogue(method);
  const dims = new Set(dimensions.map((d) => d.key));
  if (!dims.has(ask.rows)) return `rows must be one of ${[...dims].join(", ")}`;
  if (ask.by !== null && (!dims.has(ask.by) || ask.by === ask.rows)) return "by must be a different dimension";
  if (!ask.metrics.length || ask.metrics.length > 8 || ask.metrics.some((m) => !metrics.some((x) => x.key === m))) return `metrics: one to eight of ${metrics.map((m) => m.key).join(", ")}`;
  if (ask.where.length > 8 || ask.where.some((w) => !dims.has(w.by) || !Array.isArray(w.values) || !w.values.length || w.values.length > 40 || w.values.some((v) => typeof v !== "string" || v.length > 80))) return "where: up to eight conditions, each a dimension and its values";
  return null;
}

const peopleIn = (rows: Instance[]) => new Set(rows.map((r) => r.person));

// Fewer readings than this and a measure is left blank even as a hint.
export const HINT_FROM = 5;

type Cell = { people: number; hidden: boolean };
// Hide cells about too few people, then, while what is hidden holds fewer
// than kMin people, hide the next smallest too: the total minus the cells
// shown must never describe a small group. Changes the cells in place.
export function protect<T extends Cell>(cells: T[], kMin: number): T[] {
  for (const c of cells) if (c.people < kMin) c.hidden = true;
  const hidden = () => cells.filter((c) => c.hidden);
  if (!hidden().length) return cells;
  const open = cells.filter((c) => !c.hidden).sort((a, b) => a.people - b.people);
  let held = hidden().reduce((n, c) => n + c.people, 0);
  while (held < kMin && open.length) { const next = open.shift()!; next.hidden = true; held += next.people; }
  return cells;
}

export function exploreReport(scope: Scope, ask: Ask) {
  return answer(`explore|${scope.days}|${scope.end}|${JSON.stringify(scope.filter)}|${JSON.stringify(ask)}`, (all, method) => {
    const { dimensions, metrics } = catalogue(method);
    const dim = (key: string) => dimensions.find((d) => d.key === key)!;
    const to = scope.end ?? Date.now();
    const period = within(all, to - scope.days * DAY, scope.end ?? Infinity);
    const kMin = method.kMin;
    const loose: Method = { ...method, nMin: Math.min(method.nMin, HINT_FROM) };

    // What each dimension can be filtered by: values held by enough people.
    const values = Object.fromEntries(dimensions.map((d) => {
      const people = new Map<string, Set<string>>();
      for (const r of period) { const v = d.of(r); if (v !== null) (people.get(v) ?? people.set(v, new Set()).get(v)!).add(r.person); }
      return [d.key, [...people].filter(([, s]) => s.size >= kMin).map(([v]) => v).sort()];
    }));
    const base = { method: { version: method.version, labels: method.labels, nMin: method.nMin, kMin, hintFrom: HINT_FROM }, values,
      names: Object.fromEntries([["task", Object.fromEntries(method.journeys.flatMap((j) => j.transactions.map((t) => [t.task, t.name])))], ["journey", Object.fromEntries(method.journeys.map((j) => [j.id, j.name]))]]) };

    // The filter bar, then the conditions. Each condition keeps runs whose value is one of those listed.
    const keep = (r: Instance) => matches(scope.filter)(r) && ask.where.every((w) => w.values.includes(dim(w.by).of(r) ?? ""));
    const chosen = period.filter(keep);
    const everyone = peopleIn(period), mine = peopleIn(chosen);
    const left = everyone.size - mine.size;
    // Too few in, or too few left out: comparing this view with "everyone" would describe them.
    if (chosen.length && (mine.size < kMin || (left > 0 && left < kMin))) return { ...base, hidden: true as const, people: null };

    const asked = ask.metrics.map((key) => metrics.find((m) => m.key === key)!);
    // Runs with no value for the dimension (worker type unknown, say) are in
    // the total but in no row: protect() counts them as already hidden.
    const split = (rows: Instance[], d: Dimension) => {
      const out = new Map<string, Instance[]>(), none: Instance[] = [];
      for (const r of rows) { const v = d.of(r); if (v === null) none.push(r); else (out.get(v) ?? out.set(v, []).get(v)!).push(r); }
      return { out, none };
    };
    type Row = { key: string; people: number; hidden: boolean; runs: Instance[] };
    const cellsOf = ({ out, none }: ReturnType<typeof split>): Row[] => {
      const cells: Row[] = [...out].map(([key, runs]) => ({ key, runs, people: peopleIn(runs).size, hidden: false }));
      const rest = none.length ? [{ key: "", runs: none, people: peopleIn(none).size, hidden: true }] : [];
      protect([...cells, ...rest], kMin);
      return cells;
    };
    // The numbers for one cell: a result, a hint ("few readings"), or nothing.
    const measured = (row: Row) => {
      if (row.hidden) return { key: row.key, people: null, hidden: true, values: Object.fromEntries(asked.map((m) => [m.key, null])), thin: [] as string[] };
      const thin: string[] = [];
      const vals = Object.fromEntries(asked.map((m) => {
        const strict = m.of(row.runs, method);
        if (strict !== null || m.unit === "count") return [m.key, strict];
        const hint = m.of(row.runs, loose);
        if (hint !== null) thin.push(m.key);
        return [m.key, hint];
      }));
      return { key: row.key, people: row.people, hidden: false, values: vals, thin };
    };
    const top = cellsOf(split(chosen, dim(ask.rows)));
    const rows = top.map((row) => ({
      ...measured(row),
      // A hidden row keeps its parts hidden too.
      ...(ask.by ? { children: row.hidden ? [] : cellsOf(split(row.runs, dim(ask.by))).map(measured) } : {}),
    }));
    return {
      ...base, hidden: false as const, people: mine.size, tasks: chosen.length,
      rows, total: measured({ key: "", runs: chosen, people: mine.size, hidden: false }),
      metrics: asked.map(({ key, name, unit, about }) => ({ key, name, unit, about })),
    };
  });
}
