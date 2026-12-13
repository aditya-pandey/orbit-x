// FLOW, the EX score, and nothing else: no database, no web server, so every
// rule can be tested on its own (test/score.test.ts).
//
// Flow is the share of moments that flowed. A moment is one person trying to
// get one thing done. It flowed when it was:
//   F  First time right  finished in one go, no error, not sent back
//   L  Light             steps and app switches within the task's promise
//   O  On time           time on task and turnaround within the promise
//   W  Without help      no ticket about it (not measured until tickets link)
// and the person didn't rate it unhappy: their word wins over the numbers.
//
// The rules that matter most:
//   - Every moment counts once. No weights.
//   - A check counts against a moment only when it was measured and missed.
//     Missing data is never a fail and never a guess.
//   - Read the word left to right: a moment that misses several letters is
//     lost once, at the first, so the losses add up to the gap.
//   - Fewer than kMin people: nothing is returned for that group at all.

import type { Dimension, Method, Promised, Transaction } from "./method.ts";

export type Instance = {
  task: string; person: string; at: number;
  completed: boolean; abandoned: boolean; atStep: string | null;
  steps: number | null; minutes: number | null; switches: number | null;
  // reportsErrors: the app this run came from is known to report errors. If it
  // isn't, silence means "not measured", never "nothing went wrong".
  errors: number; errorCode: string | null; reportsErrors: boolean;
  outcome: string | null; hours: number | null; positive: boolean | null;
  channel: string; location: string; persona: string; language: string; shift: string; grade: string;
};

export const GROUP_KEYS = ["location", "persona", "language", "channel"] as const;
export type GroupKey = (typeof GROUP_KEYS)[number];
// What people can filter and break down by. Wider than GROUP_KEYS, which is
// part of the published method: the group gap is worked out from those four.
export const FILTER_KEYS = ["location", "persona", "shift", "grade", "language", "channel"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Range = [number, number];

export const LETTERS = ["F", "L", "O", "W"] as const;
export type Letter = (typeof LETTERS)[number];
// The four letters, then the person's word: the order a lost moment is counted in.
export const STAGES = ["F", "L", "O", "W", "word"] as const;
export type Stage = (typeof STAGES)[number];

// Every check, in the order it is read. Each belongs to one letter (or is the
// person's word), and each is about one measure, for fixes and problems.
export const CHECKS = ["finished", "noError", "steps", "oneApp", "time", "turnaround", "noTicket", "notUnhappy"] as const;
export type Check = (typeof CHECKS)[number];
export const STAGE_OF: Record<Check, Stage> = { finished: "F", noError: "F", steps: "L", oneApp: "L", time: "O", turnaround: "O", noTicket: "W", notUnhappy: "word" };
export const MEASURE_OF: Record<Check, Dimension | null> = { finished: "completion", noError: "reliability", steps: "effort", oneApp: "continuity", time: "time", turnaround: "speed", noTicket: null, notUnhappy: "sentiment" };
export const CHECK_OF: Partial<Record<Dimension, Check>> = Object.fromEntries(CHECKS.flatMap((c) => (MEASURE_OF[c] ? [[MEASURE_OF[c], c]] : [])));

export const round1 = (x: number) => Math.round(x * 10) / 10;

// The value below which a share q of a sorted list falls.
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const low = Math.floor(pos);
  return sorted[low]! + (sorted[Math.min(low + 1, sorted.length - 1)]! - sorted[low]!) * (pos - low);
}

// Pulls the most extreme 1% at each end back in, so one forgotten open tab
// doesn't move an average.
export function winsorise(values: (number | null)[]): (number | null)[] {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  if (sorted.length < 10) return values;
  const low = quantile(sorted, 0.01);
  const high = quantile(sorted, 0.99);
  return values.map((v) => (v === null ? null : Math.min(high, Math.max(low, v))));
}

// A small repeatable random generator (the demo data uses it).
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The likely range of a share: Wilson's 95% interval. With few moments it is
// wide, so the page can say "don't read much into this yet".
export function wilson(hits: number, n: number): Range | null {
  if (!n) return null;
  const z = 1.96, p = hits / n, d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [100 * Math.max(0, centre - half), 100 * Math.min(1, centre + half)];
}

// First time right: finished, and not sent back or rejected afterwards.
export const firstTimeRight = (r: Instance) => r.completed && (r.outcome === null || r.outcome === "done");

// ---------- Moments ----------

export type Moment = Instance & { runs: number; retried: boolean };
const HOUR = 3_600_000;
const plus = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

// Runs into moments. A try that didn't finish, followed by another start of
// the same task by the same person within retryHours, is the same moment: the
// person had one thing to do. It then isn't first time right, and its steps
// and minutes add up, so a broken task can't look busier by making people
// try again.
export function momentsOf(rows: Instance[], retryHours: number): Moment[] {
  const sorted = [...rows].sort((a, b) => (a.task < b.task ? -1 : a.task > b.task ? 1 : 0) || (a.person < b.person ? -1 : a.person > b.person ? 1 : 0) || a.at - b.at);
  const out: Moment[] = [];
  let prev: Instance | null = null;
  for (const r of sorted) {
    const open = out.at(-1);
    if (open && prev && !prev.completed && prev.task === r.task && prev.person === r.person && r.at - prev.at < retryHours * HOUR) {
      out[out.length - 1] = {
        ...r, at: open.at, runs: open.runs + 1, retried: true,
        steps: plus(open.steps, r.steps), minutes: plus(open.minutes, r.minutes), switches: plus(open.switches, r.switches),
        errors: open.errors + r.errors, errorCode: r.errorCode ?? open.errorCode, reportsErrors: open.reportsErrors || r.reportsErrors,
        positive: r.positive ?? open.positive,
      };
    } else out.push({ ...r, runs: 1, retried: false });
    prev = r;
  }
  return out;
}

// ---------- Judging one moment ----------

// true: passed. false: missed. Left out: not measured for this moment.
export type Verdict = { checks: Partial<Record<Check, boolean>>; first: Stage | null; missed: Check[] };

export function judge(m: Moment, promise: Promised): Verdict {
  const c: Partial<Record<Check, boolean>> = {};
  c.finished = firstTimeRight(m) && !m.retried;
  if (m.reportsErrors) c.noError = m.errors === 0;
  // Over the promise is a miss, finished or not. Within it only counts once
  // the task is done: half a task isn't proof that the whole was light.
  const within = (value: number | null, limit: number | undefined): boolean | undefined =>
    value === null || limit === undefined ? undefined : value > limit ? false : m.completed ? true : undefined;
  const checks: [Check, boolean | undefined][] = [
    ["steps", within(m.steps, promise.steps)],
    ["oneApp", within(m.switches, promise.switches)],
    ["time", within(m.minutes, promise.minutes)],
    ["turnaround", within(m.hours, promise.hours)],
    // noTicket: not measured until the ticket system is linked.
    ["notUnhappy", m.positive === null ? undefined : m.positive],
  ];
  for (const [key, ok] of checks) if (ok !== undefined) c[key] = ok;
  const missed = CHECKS.filter((k) => c[k] === false);
  return { checks: c, first: missed.length ? STAGE_OF[missed[0]!] : null, missed };
}

export type Judged = { m: Moment; v: Verdict };

export function judgeAll(rows: Instance[], method: Method): Map<string, Judged[]> {
  const promises = new Map<string, Promised>();
  for (const j of method.journeys) for (const t of j.transactions) promises.set(t.task, t.promise);
  const byTask = new Map<string, Judged[]>();
  for (const m of momentsOf(rows, method.retryHours)) {
    const promise = promises.get(m.task);
    if (!promise) continue;
    const list = byTask.get(m.task) ?? byTask.set(m.task, []).get(m.task)!;
    list.push({ m, v: judge(m, promise) });
  }
  return byTask;
}

// ---------- Adding moments up ----------

export type CheckTally = { n: number; failed: number; first: number; only: number };
export type StageResult = { score: number | null; n: number; lost: number };
export type FlowResult = {
  status: "measured" | "thin" | "hidden" | "none";
  n: number | null; people: number | null; flowed: number | null;
  score: number | null; ci: Range | null;
  // Delivery: F and O (right, and on time). Ease: L and W (light, and alone).
  delivery: number | null; ease: number | null;
  stages: Record<Stage, StageResult> | null;
  checks: Record<Check, CheckTally & { score: number | null }> | null;
};

const peopleIn = (list: { m: Moment }[]) => new Set(list.map((x) => x.m.person)).size;
const failsStage = (v: Verdict, stage: Stage) => v.missed.some((k) => STAGE_OF[k] === stage);

export function flowOf(list: Judged[], method: Method): FlowResult {
  const empty = { flowed: null, score: null, ci: null, delivery: null, ease: null, stages: null, checks: null };
  if (!list.length) return { status: "none", n: 0, people: 0, ...empty };
  const people = peopleIn(list);
  if (people < method.kMin) return { status: "hidden", n: null, people: null, ...empty };
  const n = list.length;
  if (n < method.nMin) return { status: "thin", n, people, ...empty };
  let flowed = 0, delivered = 0, eased = 0;
  const stages = Object.fromEntries(STAGES.map((s) => [s, { n: 0, pass: 0, lost: 0 }])) as Record<Stage, { n: number; pass: number; lost: number }>;
  const checks = Object.fromEntries(CHECKS.map((c) => [c, { n: 0, failed: 0, first: 0, only: 0 }])) as Record<Check, CheckTally>;
  for (const { v } of list) {
    if (!v.first) flowed += 1;
    else stages[v.first].lost += 1;
    if (!failsStage(v, "F") && !failsStage(v, "O")) delivered += 1;
    if (!failsStage(v, "L") && !failsStage(v, "W")) eased += 1;
    for (const s of STAGES) {
      const measured = CHECKS.some((k) => STAGE_OF[k] === s && v.checks[k] !== undefined);
      if (!measured) continue;
      stages[s].n += 1;
      if (!failsStage(v, s)) stages[s].pass += 1;
    }
    for (const k of CHECKS) {
      if (v.checks[k] === undefined) continue;
      checks[k].n += 1;
      if (v.checks[k] === false) checks[k].failed += 1;
    }
    if (v.missed.length) checks[v.missed[0]!].first += 1;
    if (v.missed.length === 1) checks[v.missed[0]!].only += 1;
  }
  const share = (hits: number, of: number) => (of ? (100 * hits) / of : null);
  return {
    status: "measured", n, people, flowed,
    score: (100 * flowed) / n, ci: wilson(flowed, n),
    delivery: (100 * delivered) / n, ease: (100 * eased) / n,
    stages: Object.fromEntries(STAGES.map((s) => [s, { score: share(stages[s].pass, stages[s].n), n: stages[s].n, lost: stages[s].lost }])) as Record<Stage, StageResult>,
    checks: Object.fromEntries(CHECKS.map((k) => [k, { ...checks[k], score: share(checks[k].n - checks[k].failed, checks[k].n) }])) as FlowResult["checks"],
  };
}

// ---------- The measures, in their own units ----------

export type DimResult = { score: number | null; value: number | null; n: number };
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;

// The plain measures behind the checks: average steps, success rate and so
// on. Fixes and problems are about these. Each one's score is the share of
// moments within the promise on its check.
export function measuresOf(list: Judged[], method: Method, flow: FlowResult): Record<Dimension, DimResult> {
  const moments = list.map((x) => x.m);
  const enough = (n: number) => n >= method.nMin;
  const avg = (values: (number | null)[]) => {
    const kept = winsorise(values).filter((v): v is number => v !== null);
    return { value: enough(kept.length) ? mean(kept) : null, n: kept.length };
  };
  const share = (of: Moment[], hit: (m: Moment) => boolean) => ({ value: enough(of.length) ? (100 * of.filter(hit).length) / of.length : null, n: of.length });
  const hours = moments.flatMap((m) => (m.hours === null ? [] : [m.hours])).sort((a, b) => a - b);
  const scoreOf = (d: Dimension) => {
    const c = CHECK_OF[d];
    return c && flow.checks ? flow.checks[c].score : null;
  };
  const values: Record<Exclude<Dimension, "inclusion">, { value: number | null; n: number }> = {
    effort: avg(moments.map((m) => m.steps)),
    time: avg(moments.map((m) => m.minutes)),
    completion: share(moments, (m) => firstTimeRight(m) && !m.retried),
    // What three in four requests are answered within.
    speed: { value: enough(hours.length) ? quantile(hours, 0.75) : null, n: hours.length },
    reliability: share(moments.filter((m) => m.reportsErrors), (m) => m.errors > 0),
    continuity: avg(moments.map((m) => m.switches)),
    sentiment: share(moments.filter((m) => m.positive !== null), (m) => m.positive === true),
  };
  return {
    ...(Object.fromEntries(Object.entries(values).map(([d, r]) => [d, { score: r.value === null ? null : scoreOf(d as Dimension), value: r.value, n: r.n }])) as Record<Exclude<Dimension, "inclusion">, DimResult>),
    inclusion: { score: null, value: null, n: 0 },
  };
}

// ---------- Groups ----------

export type GroupResult = {
  value: string; hidden: boolean; score: number | null; ci: Range | null; n: number | null; people: number | null;
  values: { steps: number | null; minutes: number | null; success: number | null; turnaround: number | null; errors: number | null; satisfaction: number | null } | null;
};

// One task's Flow for each group of one kind (e.g. each location). Groups
// too small to publish come back hidden, with no numbers at all.
export function flowGroups(list: Judged[], method: Method, by: FilterKey): GroupResult[] {
  const groups = new Map<string, Judged[]>();
  for (const x of list) (groups.get(x.m[by]) ?? groups.set(x.m[by], []).get(x.m[by])!).push(x);
  return [...groups].map(([value, mine]) => {
    const flow = flowOf(mine, method);
    if (flow.status === "hidden" || flow.status === "thin" || flow.score === null) return { value, hidden: true, score: null, ci: null, n: null, people: null, values: null };
    const d = measuresOf(mine, method, flow);
    return {
      value, hidden: false, score: flow.score, ci: flow.ci, n: flow.n, people: flow.people,
      values: { steps: d.effort.value, minutes: d.time.value, success: d.completion.value, turnaround: d.speed.value, errors: d.reliability.value, satisfaction: d.sentiment.value },
    };
  });
}

// The group gap, shown beside the score: the worst-served group against
// everyone. With many small groups one always comes last by luck, so a group
// only counts as worse off when even the top of its likely range is below
// the overall share.
export function weakestGroup(list: Judged[], method: Method, overall: number | null): { by: GroupKey; value: string; score: number; parity: number } | null {
  if (overall === null || overall <= 0) return null;
  let weakest: { by: GroupKey; value: string; score: number; parity: number } | null = null;
  for (const by of GROUP_KEYS) {
    const groups = flowGroups(list, method, by).filter((g) => g.score !== null && g.value !== "unknown");
    if (groups.length < 2) continue;
    for (const g of groups) if (g.ci![1] < overall && (!weakest || g.score! < weakest.score)) weakest = { by, value: g.value, score: g.score!, parity: g.score! / overall };
  }
  return weakest;
}

// ---------- One task ----------

export type TxnResult = FlowResult & {
  task: string;
  dims: Record<Dimension, DimResult>;
  detail: { steps: number | null; minutes: number | null; weakest: { by: GroupKey; value: string; score: number } | null };
};

export function flowTask(list: Judged[], txn: Transaction, method: Method, options: { groups?: boolean } = {}): TxnResult {
  const flow = flowOf(list, method);
  const dims = measuresOf(flow.status === "measured" || flow.status === "thin" ? list : [], method, flow);
  const weakest = options.groups !== false && flow.score !== null ? weakestGroup(list, method, flow.score) : null;
  if (weakest) dims.inclusion = { score: null, value: weakest.parity, n: list.length };
  return {
    ...flow, task: txn.task, dims,
    detail: { steps: dims.effort.value, minutes: dims.time.value, weakest: weakest && { by: weakest.by, value: weakest.value, score: weakest.score } },
  };
}
