// Reads task runs for a period and turns them into the answers the console
// shows: the EX Index, each journey, and what is getting in people's way.
// Every answer is about a group. Person ids are used here only to count how
// many different people a group has, and never leave this file.

import { currentSpace, pool } from "../db.ts";
import { liveMethod, DIMENSIONS, type Dimension, type Journey, type Method, type Transaction } from "./method.ts";
import {
  combine, FILTER_KEYS, firstTimeRight, importance, middle95, quantile, scoreGroups, scoreIndex, scoreJourney, scoreTransaction, winsorise,
  type GroupKey, type Instance, type Range, type TxnResult, type TxnScore,
} from "./score.ts";
import { DAY, keysOf, LONGEST, matches, scopeKey, singlesOut, type Grouped, type Scope } from "./scope.ts";

export { DAY } from "./scope.ts";
const TREND_WEEKS = 12;
const RESAMPLES = 200;
// Two of the longest periods: the one asked about and the one before it.
const LOADED_DAYS = LONGEST * 2;
// A run still open after this long counts as not finished.
const OPEN_FOR = "1 hour";

type Stored = { at: number; rows: Instance[] };

const ROWS_SQL = `
  SELECT i.task, i.person_id AS person, extract(epoch FROM i.started_at)::float8 * 1000 AS at,
         i.completed, i.abandoned, i.at_step AS "atStep",
         i.steps, i.active_ms / 60000 AS minutes, i.switches,
         i.errors, i.error_code AS "errorCode", COALESCE(i.source_id = ANY (r.sources), false) AS "reportsErrors", i.outcome, i.hours, i.positive,
         CASE WHEN s.kind = 'server' THEN 'unknown' WHEN s.id LIKE '%kiosk%' THEN 'kiosk' ELSE COALESCE(s.kind, 'unknown') END AS channel,
         COALESCE(p.attributes->>'locationId', 'unknown') AS location,
         COALESCE(p.attributes->>'persona', 'unknown')    AS persona,
         COALESCE(p.attributes->>'shiftCode', 'unknown')  AS shift,
         COALESCE(p.attributes->>'grade', 'unknown')      AS grade,
         COALESCE(p.attributes->>'language', 'unknown')   AS language
  FROM ex_instances i
  LEFT JOIN profiles p ON p.person_id = i.person_id
  LEFT JOIN sources s ON s.id = i.source_id
  -- Apps that have ever linked an error to a task.
  CROSS JOIN (SELECT array_agg(DISTINCT source_id) AS sources FROM ex_instances WHERE errors > 0) r
  WHERE NOT i.is_test
    AND i.started_at >= now() - make_interval(days => $1)
    AND (i.completed OR i.abandoned OR i.started_at < now() - interval '${OPEN_FOR}')`;

// One sandbox's recent runs, kept for a few seconds: one page asks several
// questions about the same runs. Cleared after each rebuild (forgetRuns).
const kept = new Map<string, Stored>();
const KEEP_MS = 30_000;
export const forgetRuns = () => { kept.delete(currentSpace().schema); answers.delete(currentSpace().schema); };

async function loadRuns(): Promise<Stored> {
  const { schema } = currentSpace();
  const hit = kept.get(schema);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit;
  const { rows } = await pool.query<Instance>(ROWS_SQL, [LOADED_DAYS]);
  const fresh = { at: Date.now(), rows };
  kept.set(schema, fresh);
  answers.delete(schema);
  return fresh;
}

// ---------- Scoring a set of runs ----------

type Scored = {
  txns: Map<string, TxnScore>;
  journeys: { journey: Journey; score: number | null; ci: Range | null; n: number; samples: number[] | null }[];
  index: ReturnType<typeof scoreIndex> & { ci: Range | null };
};

export function byTask(rows: Instance[]): Map<string, Instance[]> {
  const map = new Map<string, Instance[]>();
  for (const r of rows) {
    const list = map.get(r.task);
    if (list) list.push(r); else map.set(r.task, [r]);
  }
  return map;
}

// The share of people in a journey who said it went well: what a small
// sample of answers is pulled towards.
export function priorFor(journey: Journey, tasks: Map<string, Instance[]>): number {
  let yes = 0, n = 0;
  for (const t of journey.transactions) for (const r of tasks.get(t.task) ?? []) if (r.positive !== null) { n += 1; if (r.positive) yes += 1; }
  return n ? yes / n : 0.5;
}

export function scoreAll(rows: Instance[], method: Method, options: { resamples: number; inclusion: boolean }): Scored {
  const tasks = byTask(rows);
  const txns = new Map<string, TxnScore>();
  const journeys = method.journeys.map((journey) => {
    const prior = priorFor(journey, tasks);
    const parts = journey.transactions.map((t) => {
      const scored = scoreTransaction(tasks.get(t.task) ?? [], t, method, prior, options);
      txns.set(t.task, scored);
      return scored;
    });
    const score = scoreJourney(parts.map((p) => p.result));
    let samples: number[] | null = null;
    if (score !== null && options.resamples) {
      samples = Array.from({ length: options.resamples }, (_, b) =>
        scoreJourney(parts.map((p) => ({ n: p.result.n, score: p.samples ? p.samples[b]! : null })))!);
    }
    return { journey, score, samples, ci: middle95(samples), n: parts.reduce((sum, p) => sum + (p.result.n ?? 0), 0) };
  });
  const asInput = (pick: (j: (typeof journeys)[number]) => number | null) =>
    journeys.map((j) => ({ id: j.journey.id, critical: j.journey.critical, importance: importance(j.journey), score: pick(j) }));
  const index = scoreIndex(asInput((j) => j.score), method);
  const draws = index.score !== null && options.resamples
    ? Array.from({ length: options.resamples }, (_, b) => scoreIndex(asInput((j) => (j.samples ? j.samples[b]! : null)), method).score!)
    : null;
  return { txns, journeys, index: { ...index, ci: middle95(draws) } };
}

// A change only counts as a change when it is bigger than the uncertainty in
// both scores together. Anything smaller is reported as "no clear change".
export function compare(now: { score: number | null; ci: Range | null }, before: { score: number | null; ci: Range | null }) {
  if (now.score === null || before.score === null || !now.ci || !before.ci) return null;
  const half = (r: Range) => (r[1] - r[0]) / 2;
  const diff = now.score - before.score;
  return { diff, clear: Math.abs(diff) > Math.hypot(half(now.ci), half(before.ci)) };
}

// ---------- What gets in people's way ----------

export type FrictionKind = "drop_off" | "redo" | "slow" | "effort" | "errors" | "switching" | "unequal" | "unhappy";
export type Friction = {
  id: string; kind: FrictionKind; dimension: Dimension;
  task: string; transaction: string; journeyId: string; journey: string; critical: boolean; system: string;
  figure: number; target: number; unit: "percent" | "hours" | "steps" | "switches" | "ratio";
  detail: { step?: string; stepShare?: number; code?: string; codeShare?: number; by?: GroupKey; group?: string; groupScore?: number; overall?: number; minutes?: number };
  affected: number; runs: number; gain: number; journeyGain: number;
};

// The most common value in a list, and its share. Null when it stands for
// too few runs to publish.
function commonest(values: string[], least: number): { value: string; share: number } | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return top && top[1] >= least ? { value: top[0], share: top[1] / values.length } : null;
}

// "What would the scores be if this one thing reached its target?" Recomputes
// with the published method, so the ranking is arithmetic, not opinion.
function gainFrom(scored: Scored, method: Method, journey: Journey, task: string, dimension: Dimension) {
  const { result } = scored.txns.get(task)!;
  const dims = Object.fromEntries(DIMENSIONS.map((d) => [d, d === dimension ? 100 : result.dims[d].score]));
  const better = combine(dims, method).score;
  const parts = journey.transactions.map((t) => {
    const r = scored.txns.get(t.task)!.result;
    return { n: r.n, score: t.task === task ? better : r.score };
  });
  const journeyScore = scoreJourney(parts);
  const before = scored.journeys.find((j) => j.journey.id === journey.id)!.score;
  const index = scoreIndex(scored.journeys.map((j) => ({
    id: j.journey.id, critical: j.journey.critical, importance: importance(j.journey),
    score: j.journey.id === journey.id ? journeyScore : j.score,
  })), method);
  return { gain: (index.score ?? 0) - (scored.index.score ?? 0), journeyGain: (journeyScore ?? 0) - (before ?? 0) };
}

function findFriction(rows: Instance[], scored: Scored, method: Method): Friction[] {
  const tasks = byTask(rows);
  const found: Friction[] = [];
  for (const journey of method.journeys) {
    for (const t of journey.transactions) {
      const { result: r } = scored.txns.get(t.task)!;
      if (r.score === null) continue;
      const list = tasks.get(t.task) ?? [];
      const add = (kind: FrictionKind, dimension: Dimension, unit: Friction["unit"], figure: number, target: number, affected: number, detail: Friction["detail"] = {}) =>
        found.push({
          id: `${t.task}:${kind}`, kind, dimension, unit, figure, target, detail, affected, runs: list.length,
          task: t.task, transaction: t.name, journeyId: journey.id, journey: journey.name, critical: journey.critical, system: t.system,
          ...gainFrom(scored, method, journey, t.task, dimension),
        });
      const d = r.dims;
      const unfinished = list.filter((x) => !x.completed);
      const returned = list.filter((x) => x.completed && !firstTimeRight(x));
      if (d.completion.score !== null && d.completion.value! < 90) {
        const target = method.floors.completion[1];
        // One problem, named after whichever part of it is bigger.
        if (unfinished.length >= returned.length) {
          const step = commonest(unfinished.flatMap((x) => (x.atStep ? [x.atStep] : [])), method.kMin);
          add("drop_off", "completion", "percent", d.completion.value!, target, unfinished.length, step ? { step: step.value, stepShare: step.share } : {});
        } else {
          const how = commonest(returned.map((x) => x.outcome!), method.kMin);
          add("redo", "completion", "percent", d.completion.value!, target, returned.length, how ? { code: how.value, codeShare: how.share } : {});
        }
      }
      if (d.speed.score !== null && d.speed.score < 70) add("slow", "speed", "hours", d.speed.value!, t.hours[0], list.filter((x) => x.hours !== null && x.hours > t.hours[0]).length);
      if (d.effort.score !== null && d.effort.score < 70 && r.detail.steps !== null) {
        add("effort", "effort", "steps", r.detail.steps, t.steps[0], list.filter((x) => x.steps !== null && x.steps > t.steps[0]).length, r.detail.minutes === null ? {} : { minutes: r.detail.minutes });
      }
      if (d.reliability.score !== null && d.reliability.value! > 3) {
        const failed = list.filter((x) => x.errors > 0);
        const code = commonest(failed.flatMap((x) => (x.errorCode ? [x.errorCode] : [])), method.kMin);
        add("errors", "reliability", "percent", d.reliability.value!, method.floors.reliability[1], failed.length, code ? { code: code.value, codeShare: code.share } : {});
      }
      if (d.continuity.score !== null && d.continuity.value! > 2) add("switching", "continuity", "switches", d.continuity.value!, t.switches[0], list.filter((x) => (x.switches ?? 0) > t.switches[0]).length);
      if (d.sentiment.score !== null && d.sentiment.value! < 60) add("unhappy", "sentiment", "percent", d.sentiment.value!, method.floors.sentiment[1], list.filter((x) => x.positive === false).length);
      if (d.inclusion.score !== null && d.inclusion.value! < 0.85 && r.detail.weakest) {
        const w = r.detail.weakest;
        add("unequal", "inclusion", "ratio", d.inclusion.value!, method.floors.inclusion[1], list.filter((x) => x[w.by] === w.value).length, { by: w.by, group: w.value, groupScore: w.score, overall: r.score });
      }
    }
  }
  // Fewer than nMin affected runs isn't a pattern yet.
  return found.filter((f) => f.affected >= method.kMin).sort((a, b) => b.gain - a.gain || b.journeyGain - a.journeyGain || b.affected - a.affected);
}

// ---------- Answers ----------

const answers = new Map<string, Map<string, unknown>>();

// Runs work once per question until the runs change.
export async function answer<T>(question: string, work: (rows: Instance[], method: Method) => T): Promise<T | null> {
  const method = await liveMethod();
  if (!method) return null;
  const { rows } = await loadRuns();
  const { schema } = currentSpace();
  const mine = answers.get(schema) ?? answers.set(schema, new Map()).get(schema)!;
  const key = `${method.version}|${question}`;
  if (!mine.has(key)) mine.set(key, work(rows, method));
  return mine.get(key) as T;
}

export const isSynthetic = () => currentSpace().sandbox === "demo";
export const publicMethod = (m: Method) => ({ version: m.version, status: m.status, nMin: m.nMin, kMin: m.kMin, cap: m.cap, provisionalBelow: m.provisionalBelow, labels: m.labels });
export const within = <T extends { at: number }>(rows: T[], from: number, to: number) => rows.filter((r) => r.at >= from && r.at < to);

// Which groups can be chosen: only those large enough to publish.
export function choices(rows: Grouped[], method: Method) {
  return FILTER_KEYS.map((by) => {
    const people = new Map<string, Set<string>>();
    for (const r of rows) (people.get(r[by]) ?? people.set(r[by], new Set()).get(r[by])!).add(r.person);
    const all = [...people].filter(([value]) => value !== "unknown");
    const open = all.filter(([, set]) => set.size >= method.kMin).map(([value]) => value).sort();
    return { by, values: open, hidden: all.length - open.length };
  });
}

// A measure with how many readings it rests on and how much it could move by
// chance (noise, at 95%), so the page can tell a change from a wobble.
export type Measure = { value: number; n: number; noise: number } | null;
export type Metrics = {
  tasks: number; people: number;
  success: Measure; steps: Measure; minutes: Measure; turnaround: Measure; errors: Measure; satisfaction: Measure;
};

// The standard measures for a set of runs, in their own units. Null when
// there are too few readings to publish.
export function metricsOf(rows: Instance[], method: Method): Metrics {
  const share = (of: Instance[], hit: (r: Instance) => boolean): Measure => {
    if (of.length < method.nMin) return null;
    const p = of.filter(hit).length / of.length;
    return { value: 100 * p, n: of.length, noise: 196 * Math.sqrt((p * (1 - p)) / of.length) };
  };
  const hours = rows.flatMap((r) => (r.hours === null ? [] : [r.hours])).sort((a, b) => a - b);
  return {
    tasks: rows.length, people: new Set(rows.map((r) => r.person)).size,
    success: share(rows, firstTimeRight),
    // ACT in the EX-Next concept: average clicks (taps) per task.
    steps: average(rows.map((r) => r.steps), method),
    minutes: average(rows.map((r) => r.minutes), method),
    // Like the score: what three in four requests are answered within.
    turnaround: hours.length < method.nMin ? null : { value: quantile(hours, 0.75), n: hours.length, noise: (1.96 * 1.36 * spread(hours)) / Math.sqrt(hours.length) },
    errors: share(rows.filter((r) => r.reportsErrors), (r) => r.errors > 0),
    satisfaction: share(rows.filter((r) => r.positive !== null), (r) => r.positive === true),
  };
}
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
const spread = (list: number[]) => { const m = mean(list); return Math.sqrt(list.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, list.length - 1)); };
export function average(values: (number | null)[], method: Method): Measure {
  const list = winsorise(values).filter((v): v is number => v !== null);
  return list.length < method.nMin ? null : { value: mean(list), n: list.length, noise: (1.96 * spread(list)) / Math.sqrt(list.length) };
}

// The same measures week by week, as plain numbers for a chart.
const plain = (m: Metrics) => ({ tasks: m.tasks, success: m.success?.value ?? null, steps: m.steps?.value ?? null, minutes: m.minutes?.value ?? null, turnaround: m.turnaround?.value ?? null, errors: m.errors?.value ?? null, satisfaction: m.satisfaction?.value ?? null });

// The period asked about, the one just before it, and the twelve points of
// the trend. Each point covers the same length of time as the headline, so
// the last point is the headline. Single weeks would lose the smaller
// journeys (too few runs) and flatter the line.
function windows(all: Instance[], { days, end, filter }: Scope) {
  const now = Date.now(), to = end ?? now;
  const rows = all.filter(matches(filter));
  const earliest = now - LOADED_DAYS * DAY;
  return {
    everyone: within(all, to - days * DAY, end ?? Infinity),
    current: within(rows, to - days * DAY, end ?? Infinity),
    before: within(rows, to - 2 * days * DAY, to - days * DAY),
    points: Array.from({ length: TREND_WEEKS }, (_, i) => {
      const last = i === TREND_WEEKS - 1;
      const at = to - (TREND_WEEKS - 1 - i) * 7 * DAY, from = at - days * DAY;
      // A window that starts before the data we keep would be half empty.
      return { end: new Date(at).toISOString(), rows: from < earliest - DAY ? [] : within(rows, from, last ? end ?? Infinity : at) };
    }),
  };
}
const filtered = (scope: Scope) => keysOf(scope.filter).length > 0;
// Whether this view must stay hidden, because it is about too few people.
const hide = (everyone: Instance[], scope: Scope, method: Method) =>
  everyone.length > 0 && singlesOut(everyone, scope.filter, method.kMin);
// peopleSoFar: how many different people tried a task in these dates, so an
// empty page can say how far it is from showing. Only without filters: a
// count under a filter could point at someone.
const about = (scope: Scope, everyone: Instance[], method: Method) =>
  ({ days: scope.days, filter: scope.filter, synthetic: isSynthetic(), method: publicMethod(method), choices: choices(everyone, method),
     peopleSoFar: filtered(scope) ? null : new Set(everyone.map((r) => r.person)).size });

// A journey's seven dimensions: its transactions' scores, weighted by use.
function journeyDims(journey: Journey, scored: Scored): Record<Dimension, number | null> {
  return Object.fromEntries(DIMENSIONS.map((d) => {
    let sum = 0, n = 0;
    for (const t of journey.transactions) {
      const r = scored.txns.get(t.task)!.result;
      const s = r.dims[d].score;
      if (s !== null && r.n) { sum += s * r.n; n += r.n; }
    }
    return [d, n ? sum / n : null];
  })) as Record<Dimension, number | null>;
}

export function indexReport(scope: Scope) {
  return answer(`index|${scopeKey(scope)}`, (all, method) => {
    const w = windows(all, scope);
    const base = about(scope, w.everyone, method);
    if (hide(w.everyone, scope, method)) return { ...base, hidden: true as const };
    const options = { resamples: RESAMPLES, inclusion: !filtered(scope) };
    const scored = scoreAll(w.current, method, options);
    const before = scoreAll(w.before, method, options);
    const tasks = byTask(w.current);
    const rowsOf = (j: Journey, from: Map<string, Instance[]>) => j.transactions.flatMap((t) => from.get(t.task) ?? []);
    const trend = w.points.map((p) => {
      const s = scoreAll(p.rows, method, { resamples: 0, inclusion: options.inclusion });
      return {
        end: p.end, score: s.index.score, provisional: s.index.provisional, metrics: plain(metricsOf(p.rows, method)),
        journeys: Object.fromEntries(s.journeys.filter((j) => j.score !== null).map((j) => [j.journey.id, j.score])),
        // Each task's score at this point, for the small line on its card.
        byTask: Object.fromEntries([...s.txns].filter(([, x]) => x.result.score !== null).map(([task, x]) => [task, x.result.score])),
      };
    });
    return {
      ...base, hidden: false as const, runs: w.current.length, people: new Set(w.current.map((r) => r.person)).size,
      metrics: { now: metricsOf(w.current, method), before: metricsOf(w.before, method) },
      weights: method.weights,
      index: { ...scored.index, change: compare(scored.index, before.index) },
      journeys: scored.journeys.map((j, i) => ({
        id: j.journey.id, name: j.journey.name, goal: j.journey.goal, critical: j.journey.critical, systems: j.journey.systems,
        importance: importance(j.journey), score: j.score, ci: j.ci, n: j.n, change: compare(j, before.journeys[i]!),
        metrics: j.score === null ? null : metricsOf(rowsOf(j.journey, tasks), method),
        dims: journeyDims(j.journey, scored),
        transactions: j.journey.transactions.map((t) => {
          const r = scored.txns.get(t.task)!.result;
          return {
            task: t.task, name: t.name, system: t.system, status: r.status, score: r.score, n: r.n, detail: { steps: r.detail.steps, minutes: r.detail.minutes },
            change: compare(r, before.txns.get(t.task)!.result),
            dims: r.dims, targets: { steps: t.steps, minutes: t.minutes, hours: t.hours, switches: t.switches, ...method.floors },
          };
        }),
      })),
      trend,
      // The most valuable fixes, one per transaction so they differ.
      friction: findFriction(w.current, scored, method).filter((f, i, all_) => all_.findIndex((g) => g.task === f.task) === i).slice(0, 7),
    };
  });
}

export function frictionReport(scope: Scope) {
  return answer(`friction|${scopeKey(scope)}`, (all, method) => {
    const { everyone, current } = windows(all, scope);
    const base = about(scope, everyone, method);
    if (hide(everyone, scope, method)) return { ...base, hidden: true as const };
    const scored = scoreAll(current, method, { resamples: 0, inclusion: !filtered(scope) });
    return { ...base, hidden: false as const, runs: current.length, index: scored.index, friction: findFriction(current, scored, method) };
  });
}

// Where attempts stop, step by step, biggest first. Steps that stopped
// fewer than kMin attempts are added together so none points at anyone.
function whereTheyStop(list: Instance[], least: number) {
  const counts = new Map<string, number>();
  for (const r of list) if (!r.completed) counts.set(r.atStep ?? "not recorded", (counts.get(r.atStep ?? "not recorded") ?? 0) + 1);
  const shown = [...counts].filter(([, n]) => n >= least).map(([step, runs]) => ({ step, runs })).sort((a, b) => b.runs - a.runs);
  const other = [...counts.values()].reduce((a, b) => a + b, 0) - shown.reduce((a, s) => a + s.runs, 0);
  return { shown, other: other >= least ? other : null };
}

export function journeyReport(id: string, scope: Scope) {
  return answer(`journey|${id}|${scopeKey(scope)}`, (all, method) => {
    const journey = method.journeys.find((j) => j.id === id);
    if (!journey) return undefined;
    const w = windows(all, scope);
    const base = { ...about(scope, w.everyone, method), weights: method.weights };
    const what = { id, name: journey.name, goal: journey.goal, critical: journey.critical, systems: journey.systems, reach: journey.reach, frequency: journey.frequency, importance: importance(journey) };
    if (hide(w.everyone, scope, method)) return { ...base, hidden: true as const, journey: what };
    const options = { resamples: RESAMPLES, inclusion: !filtered(scope) };
    const scored = scoreAll(w.current, method, options);
    const before = scoreAll(w.before, method, options);
    const mine = scored.journeys.find((j) => j.journey.id === id)!;
    const tasks = byTask(w.current), earlier = byTask(w.before);
    const prior = priorFor(journey, tasks);
    const weeks = w.points.map((p) => ({ end: p.end, tasks: byTask(p.rows) }));
    const rowsOf = (from: Map<string, Instance[]>) => journey.transactions.flatMap((t) => from.get(t.task) ?? []);
    // Numbers about fewer than kMin people stay here.
    const safe = (rows: Instance[]) => (new Set(rows.map((r) => r.person)).size < method.kMin ? null : metricsOf(rows, method));
    return {
      ...base, hidden: false as const,
      journey: { ...what, score: mine.score, ci: mine.ci, n: mine.n, change: compare(mine, before.journeys.find((j) => j.journey.id === id)!) },
      metrics: { now: safe(rowsOf(tasks)), before: safe(rowsOf(earlier)) },
      trend: weeks.map((p) => {
        const m = safe(rowsOf(p.tasks));
        return { end: p.end, metrics: m && plain(m), score: scoreJourney(journey.transactions.map((t) => scoreTransaction(p.tasks.get(t.task) ?? [], t, method, prior).result)) };
      }),
      transactions: journey.transactions.map((t: Transaction) => {
        const list = tasks.get(t.task) ?? [];
        const r: TxnResult = scored.txns.get(t.task)!.result;
        const open = r.status === "measured" || r.status === "thin";
        return {
          ...r, name: t.name, system: t.system, basis: t.basis,
          targets: { steps: t.steps, minutes: t.minutes, hours: t.hours, switches: t.switches, ...method.floors },
          // Each of the seven, week by week. The group gap needs every group, so it has none.
          weeks: weeks.map((p) => {
            const { dims } = scoreTransaction(p.tasks.get(t.task) ?? [], t, method, prior, { inclusion: false }).result;
            return { end: p.end, dims: Object.fromEntries(DIMENSIONS.map((d) => [d, dims[d].score])), values: Object.fromEntries(DIMENSIONS.map((d) => [d, dims[d].value])) };
          }),
          groups: open ? FILTER_KEYS.filter((by) => scope.filter[by] === undefined).map((by) => ({ by, groups: scoreGroups(list, t, method, prior, by).filter((g) => g.value !== "unknown").sort((a, b) => (a.score ?? 999) - (b.score ?? 999)) })) : [],
          stops: open ? whereTheyStop(list, method.kMin) : { shown: [], other: null },
        };
      }),
      friction: findFriction(w.current, scored, method).filter((f) => f.journeyId === id),
    };
  });
}

// Which of the seven dimensions each transaction can be scored on today, and
// what is still missing. Counts only, over the last 28 days.
export function readinessReport() {
  return answer("readiness", (all, method) => {
    const rows = within(all, Date.now() - 28 * DAY, Infinity);
    const scored = scoreAll(rows, method, { resamples: 0, inclusion: true });
    return {
      synthetic: isSynthetic(), coverage: scored.index.coverage, runs: rows.length,
      journeys: method.journeys.map((j) => ({
        id: j.id, name: j.name, critical: j.critical, systems: j.systems,
        transactions: j.transactions.map((t) => {
          const r = scored.txns.get(t.task)!.result;
          return { task: t.task, name: t.name, system: t.system, basis: t.basis, status: r.status, n: r.n, evidence: r.evidence, ready: Object.fromEntries(DIMENSIONS.map((d) => [d, r.dims[d].score !== null])) };
        }),
      })),
    };
  });
}
