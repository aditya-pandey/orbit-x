// Reads task runs for a period and turns them into the answers the console
// shows: Flow overall, for each journey and task, and what is getting in
// people's way. Every answer is about a group. Person ids are used here only
// to count how many different people a group has, and never leave this file.

import { currentSpace, pool } from "../db.ts";
import { liveMethod, type Dimension, type Journey, type Method, type Transaction } from "./method.ts";
import {
  CHECKS, FILTER_KEYS, firstTimeRight, flowGroups, flowOf, flowTask, judgeAll, MEASURE_OF, quantile, wilson, winsorise,
  type Check, type FlowResult, type GroupKey, type Instance, type Judged, type Range, type TxnResult,
} from "./score.ts";
import { DAY, keysOf, LONGEST, matches, scopeKey, singlesOut, type Grouped, type Scope } from "./scope.ts";

export { DAY } from "./scope.ts";
const TREND_WEEKS = 12;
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

export type Scored = {
  judged: Map<string, Judged[]>;
  txns: Map<string, TxnResult>;
  journeys: { journey: Journey; list: Judged[]; result: FlowResult; score: number | null; ci: Range | null; n: number | null }[];
  index: FlowResult & { belowFloor: string[] };
};

export function byTask(rows: Instance[]): Map<string, Instance[]> {
  const map = new Map<string, Instance[]>();
  for (const r of rows) {
    const list = map.get(r.task);
    if (list) list.push(r); else map.set(r.task, [r]);
  }
  return map;
}

// Every moment counts once: a journey is all its tasks' moments, and Flow is
// every journey's moments together. groups: also work out the group gap,
// which needs every group, so not under a filter.
export function scoreAll(rows: Instance[], method: Method, options: { groups?: boolean } = {}): Scored {
  const judged = judgeAll(rows, method);
  const txns = new Map<string, TxnResult>();
  const journeys = method.journeys.map((journey) => {
    const list: Judged[] = [];
    for (const t of journey.transactions) {
      const mine = judged.get(t.task) ?? [];
      txns.set(t.task, flowTask(mine, t, method, { groups: options.groups }));
      list.push(...mine);
    }
    const result = flowOf(list, method);
    return { journey, list, result, score: result.score, ci: result.ci, n: result.n };
  });
  const index = flowOf(journeys.flatMap((j) => j.list), method);
  // A critical journey under the floor is flagged on its own, however good the rest is.
  const belowFloor = journeys.filter((j) => j.journey.critical && j.score !== null && j.score < method.floor).map((j) => j.journey.id);
  return { judged, txns, journeys, index: { ...index, belowFloor } };
}

// A change only counts as a change when it is bigger than the uncertainty in
// both shares together. Anything smaller is reported as "no clear change".
export function compare(now: { score: number | null; ci: Range | null }, before: { score: number | null; ci: Range | null }) {
  if (now.score === null || before.score === null || !now.ci || !before.ci) return null;
  const half = (r: Range) => (r[1] - r[0]) / 2;
  const diff = now.score - before.score;
  return { diff, clear: Math.abs(diff) > Math.hypot(half(now.ci), half(before.ci)) };
}

// Delivery and Ease against the period before, judged like Flow: a change is
// only clear when it is bigger than both likely ranges together.
export function kpis(now: FlowResult, before: FlowResult) {
  const one = (key: "delivery" | "ease") => {
    const ci = (r: FlowResult) => (r[key] === null || !r.n ? null : wilson((r[key]! * r.n) / 100, r.n));
    return { value: now[key], change: compare({ score: now[key], ci: ci(now) }, { score: before[key], ci: ci(before) }) };
  };
  return { delivery: one("delivery"), ease: one("ease") };
}

// ---------- What gets in people's way ----------

export type FrictionKind = "drop_off" | "redo" | "errors" | "effort" | "switching" | "long" | "slow" | "unhappy" | "unequal";
export type Friction = {
  id: string; kind: FrictionKind; dimension: Dimension; check: Check | null;
  task: string; transaction: string; journeyId: string; journey: string; critical: boolean; system: string;
  // figure: the share of moments that missed this check, where it was measured.
  // value: the measure now, in its own unit. target: the task's promise.
  figure: number; value: number | null; target: number | null;
  detail: { step?: string; stepShare?: number; code?: string; codeShare?: number; by?: GroupKey; group?: string; groupScore?: number; overall?: number; minutes?: number };
  affected: number; runs: number; gain: number; journeyGain: number;
};

const KIND_OF: Partial<Record<Check, FrictionKind>> = { noError: "errors", steps: "effort", oneApp: "switching", time: "long", turnaround: "slow", notUnhappy: "unhappy" };
const PROMISE_OF: Partial<Record<Check, keyof Transaction["promise"]>> = { steps: "steps", oneApp: "switches", time: "minutes", turnaround: "hours" };
// A check missed by fewer than this share of a task's moments isn't a problem worth a card.
const MISSED_AT_LEAST = 8;

// The most common value in a list, and its share. Null when it stands for
// too few moments to publish.
function commonest(values: string[], least: number): { value: string; share: number } | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return top && top[1] >= least ? { value: top[0], share: top[1] / values.length } : null;
}

// What fixing it is worth is plain counting: the moments that missed only
// this check would have flowed. Every moment counts once, so the points add up.
function findFriction(scored: Scored, method: Method): Friction[] {
  const found: Friction[] = [];
  const all = scored.index.n ?? 0;
  for (const j of scored.journeys) {
    const { journey } = j;
    const inJourney = j.result.n ?? 0;
    for (const t of journey.transactions) {
      const r = scored.txns.get(t.task)!;
      if (r.score === null || !r.checks || !r.n) continue;
      const list = scored.judged.get(t.task) ?? [];
      const base = { task: t.task, transaction: t.name, journeyId: journey.id, journey: journey.name, critical: journey.critical, system: t.system, runs: r.n };
      for (const check of CHECKS) {
        const c = r.checks[check];
        if (check === "noTicket" || !c.n || c.failed < method.kMin || (100 * c.failed) / c.n < MISSED_AT_LEAST) continue;
        const missed = list.filter((x) => x.v.checks[check] === false).map((x) => x.m);
        let kind = KIND_OF[check]!, detail: Friction["detail"] = {};
        if (check === "finished") {
          const unfinished = missed.filter((m) => !m.completed), back = missed.filter((m) => m.completed);
          // One problem, named after whichever part of it is bigger.
          if (unfinished.length >= back.length) {
            kind = "drop_off";
            const step = commonest(unfinished.flatMap((m) => (m.atStep ? [m.atStep] : [])), method.kMin);
            if (step) detail = { step: step.value, stepShare: step.share };
          } else {
            kind = "redo";
            const how = commonest(back.map((m) => (m.retried ? "tried_again" : m.outcome ?? "sent_back")), method.kMin);
            if (how) detail = { code: how.value, codeShare: how.share };
          }
        } else if (check === "noError") {
          const code = commonest(missed.flatMap((m) => (m.errorCode ? [m.errorCode] : [])), method.kMin);
          if (code) detail = { code: code.value, codeShare: code.share };
        } else if (check === "steps" && r.detail.minutes !== null) detail = { minutes: r.detail.minutes };
        const dimension = MEASURE_OF[check]!;
        const promised = PROMISE_OF[check];
        found.push({
          ...base, id: `${t.task}:${kind}`, kind, dimension, check, detail,
          figure: (100 * c.failed) / c.n, value: r.dims[dimension].value, target: promised ? t.promise[promised] ?? null : null,
          affected: c.failed, gain: all ? (100 * c.only) / all : 0, journeyGain: inJourney ? (100 * c.only) / inJourney : 0,
        });
      }
      // The group gap: worth what the group would add by reaching the task's share.
      const w = r.detail.weakest;
      if (w && r.dims.inclusion.value !== null && r.dims.inclusion.value < 0.85) {
        const theirs = list.filter((x) => x.m[w.by] === w.value).length;
        const lift = (theirs * (r.score - w.score)) / 100;
        found.push({
          ...base, id: `${t.task}:unequal`, kind: "unequal", dimension: "inclusion", check: null,
          figure: r.dims.inclusion.value, value: w.score, target: null, affected: theirs,
          detail: { by: w.by, group: w.value, groupScore: w.score, overall: r.score },
          gain: all ? (100 * lift) / all : 0, journeyGain: inJourney ? (100 * lift) / inJourney : 0,
        });
      }
    }
  }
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
export const publicMethod = (m: Method) => ({ version: m.version, status: m.status, summary: m.summary, nMin: m.nMin, kMin: m.kMin, floor: m.floor, retryHours: m.retryHours, labels: m.labels });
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

// The parts of a share that the console draws: everything but the raw tallies.
const shareOf = (r: FlowResult) => ({ status: r.status, n: r.n, people: r.people, score: r.score, ci: r.ci, delivery: r.delivery, ease: r.ease, stages: r.stages });
const checksOf = (r: FlowResult) => (r.checks ? Object.fromEntries(CHECKS.map((k) => [k, { score: r.checks![k].score, n: r.checks![k].n, failed: r.checks![k].failed, lost: r.checks![k].first }])) : null);
const momentsIn = (r: FlowResult, list: Judged[]) => (r.status === "hidden" ? null : list.length);

export function indexReport(scope: Scope) {
  return answer(`index|${scopeKey(scope)}`, (all, method) => {
    const w = windows(all, scope);
    const base = about(scope, w.everyone, method);
    if (hide(w.everyone, scope, method)) return { ...base, hidden: true as const };
    const groups = !filtered(scope);
    const scored = scoreAll(w.current, method, { groups });
    const before = scoreAll(w.before, method, { groups });
    const tasks = byTask(w.current);
    const rowsOf = (j: Journey, from: Map<string, Instance[]>) => j.transactions.flatMap((t) => from.get(t.task) ?? []);
    const trend = w.points.map((p) => {
      const s = scoreAll(p.rows, method);
      return {
        end: p.end, score: s.index.score, delivery: s.index.delivery, ease: s.index.ease, metrics: plain(metricsOf(p.rows, method)),
        journeys: Object.fromEntries(s.journeys.filter((j) => j.score !== null).map((j) => [j.journey.id, j.score])),
        // Each task's Flow at this point, for the small line on its card.
        byTask: Object.fromEntries([...s.txns].filter(([, x]) => x.score !== null).map(([task, x]) => [task, x.score])),
      };
    });
    return {
      ...base, hidden: false as const, runs: w.current.length, moments: scored.index.n, people: new Set(w.current.map((r) => r.person)).size,
      metrics: { now: metricsOf(w.current, method), before: metricsOf(w.before, method) },
      index: { ...shareOf(scored.index), flowed: scored.index.flowed, checks: checksOf(scored.index), belowFloor: scored.index.belowFloor, change: compare(scored.index, before.index), kpis: kpis(scored.index, before.index) },
      journeys: scored.journeys.map((j, i) => ({
        id: j.journey.id, name: j.journey.name, goal: j.journey.goal, critical: j.journey.critical, systems: j.journey.systems,
        moments: momentsIn(j.result, j.list), ...shareOf(j.result), change: compare(j, before.journeys[i]!),
        metrics: j.score === null ? null : metricsOf(rowsOf(j.journey, tasks), method),
        transactions: j.journey.transactions.map((t) => {
          const r = scored.txns.get(t.task)!;
          return {
            task: t.task, name: t.name, system: t.system, ...shareOf(r), checks: checksOf(r),
            detail: { steps: r.detail.steps, minutes: r.detail.minutes },
            change: compare(r, before.txns.get(t.task)!), dims: r.dims, promise: t.promise,
          };
        }),
      })),
      trend,
      // The most valuable fixes, one per task so they differ.
      friction: findFriction(scored, method).filter((f, i, all_) => all_.findIndex((g) => g.task === f.task) === i).slice(0, 7),
    };
  });
}

export function frictionReport(scope: Scope) {
  return answer(`friction|${scopeKey(scope)}`, (all, method) => {
    const { everyone, current } = windows(all, scope);
    const base = about(scope, everyone, method);
    if (hide(everyone, scope, method)) return { ...base, hidden: true as const };
    const scored = scoreAll(current, method, { groups: !filtered(scope) });
    return { ...base, hidden: false as const, runs: current.length, index: shareOf(scored.index), friction: findFriction(scored, method) };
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
    const base = about(scope, w.everyone, method);
    const what = { id, name: journey.name, goal: journey.goal, critical: journey.critical, systems: journey.systems };
    if (hide(w.everyone, scope, method)) return { ...base, hidden: true as const, journey: what };
    const groups = !filtered(scope);
    const scored = scoreAll(w.current, method, { groups });
    const before = scoreAll(w.before, method, { groups });
    const mine = scored.journeys.find((j) => j.journey.id === id)!;
    const tasks = byTask(w.current), earlier = byTask(w.before);
    const weeks = w.points.map((p) => ({ end: p.end, rows: p.rows, tasks: byTask(p.rows) }));
    const weekScores = weeks.map((p) => scoreAll(p.rows.filter((r) => journey.transactions.some((t) => t.task === r.task)), method));
    const rowsOf = (from: Map<string, Instance[]>) => journey.transactions.flatMap((t) => from.get(t.task) ?? []);
    // Numbers about fewer than kMin people stay here.
    const safe = (rows: Instance[]) => (new Set(rows.map((r) => r.person)).size < method.kMin ? null : metricsOf(rows, method));
    return {
      ...base, hidden: false as const,
      journey: { ...what, moments: momentsIn(mine.result, mine.list), ...shareOf(mine.result), flowed: mine.result.flowed, checks: checksOf(mine.result), change: compare(mine, before.journeys.find((j) => j.journey.id === id)!), kpis: kpis(mine.result, before.journeys.find((j) => j.journey.id === id)!.result) },
      metrics: { now: safe(rowsOf(tasks)), before: safe(rowsOf(earlier)) },
      trend: weeks.map((p, i) => {
        const m = safe(rowsOf(p.tasks));
        const j = weekScores[i]!.journeys.find((x) => x.journey.id === id)!;
        return { end: p.end, metrics: m && plain(m), score: j.score, delivery: j.result.delivery, ease: j.result.ease };
      }),
      transactions: journey.transactions.map((t: Transaction) => {
        const list = scored.judged.get(t.task) ?? [];
        const r = scored.txns.get(t.task)!;
        const open = r.status === "measured" || r.status === "thin";
        return {
          ...r, checks: checksOf(r), name: t.name, system: t.system, basis: t.basis, promise: t.promise,
          // Each measure, week by week: its share within the promise, and its value.
          weeks: weeks.map((p, i) => {
            const x = weekScores[i]!.txns.get(t.task)!;
            return { end: p.end, score: x.score, dims: Object.fromEntries(Object.entries(x.dims).map(([d, v]) => [d, v.score])), values: Object.fromEntries(Object.entries(x.dims).map(([d, v]) => [d, v.value])) };
          }),
          groups: open ? FILTER_KEYS.filter((by) => scope.filter[by] === undefined).map((by) => ({ by, groups: flowGroups(list, method, by).filter((g) => g.value !== "unknown").sort((a, b) => (a.score ?? 999) - (b.score ?? 999)) })) : [],
          stops: open ? whereTheyStop(tasks.get(t.task) ?? [], method.kMin) : { shown: [], other: null },
        };
      }),
      friction: findFriction(scored, method).filter((f) => f.journeyId === id),
    };
  });
}

// Which checks each task can be judged on today, and what is still missing.
// Counts only, over the last 28 days. A check is "not picked" when the task
// promises nothing for it, and "not linked" when its data source isn't
// connected yet (tickets, for W).
export function readinessReport() {
  return answer("readiness", (all, method) => {
    const rows = within(all, Date.now() - 28 * DAY, Infinity);
    const scored = scoreAll(rows, method);
    const PROMISED: Partial<Record<Check, keyof Transaction["promise"]>> = { steps: "steps", oneApp: "switches", time: "minutes", turnaround: "hours" };
    return {
      synthetic: isSynthetic(), moments: scored.index.n, runs: rows.length,
      journeys: method.journeys.map((j) => ({
        id: j.id, name: j.name, critical: j.critical, systems: j.systems,
        transactions: j.transactions.map((t) => {
          const r = scored.txns.get(t.task)!;
          const ready = Object.fromEntries(CHECKS.map((k) => {
            if (k === "noTicket") return [k, "not linked"];
            const key = PROMISED[k];
            if (key && t.promise[key] === undefined) return [k, "not picked"];
            const n = r.checks?.[k].n ?? 0;
            return [k, r.status === "hidden" ? "hidden" : n >= method.nMin ? "measured" : "thin"];
          })) as Record<Check, "measured" | "thin" | "not picked" | "not linked" | "hidden">;
          const picked = Object.values(ready).filter((s) => s !== "not picked" && s !== "not linked");
          return {
            task: t.task, name: t.name, system: t.system, basis: t.basis, promise: t.promise, status: r.status, n: r.n,
            evidence: picked.length ? picked.filter((s) => s === "measured").length / picked.length : 0, ready,
          };
        }),
      })),
    };
  });
}
