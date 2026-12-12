// The EX Index maths, and nothing else: no database, no web server, so every
// rule can be tested on its own (test/score.test.ts). The method comes from
// the EX-Next concept, sections 15 to 18.
//
// The rules that matter most:
//   - Missing data is never a zero and never a guess. A dimension without
//     enough runs drops out, and the evidence figure falls instead.
//   - Fewer than kMin people: nothing is returned for that group at all.
//   - A failing critical journey caps the whole index.

import { DIMENSIONS, type Dimension, type Journey, type Method, type Transaction } from "./method.ts";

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

export type DimResult = { score: number | null; value: number | null; n: number };
export type Range = [number, number];
export type TxnResult = {
  task: string;
  status: "measured" | "thin" | "hidden" | "none";
  n: number | null; people: number | null;
  score: number | null; ci: Range | null; evidence: number;
  dims: Record<Dimension, DimResult>;
  detail: { steps: number | null; minutes: number | null; weakest: { by: GroupKey; value: string; score: number } | null };
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const round1 = (x: number) => Math.round(x * 10) / 10;

// 100 at the target, 0 at the worst value, a straight line between.
export const lowerIsBetter = (x: number, [target, worst]: [number, number]) => 100 * clamp01((worst - x) / (worst - target));
export const higherIsBetter = (x: number, [floor, target]: [number, number]) => 100 * clamp01((x - floor) / (target - floor));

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

// A small repeatable random generator: the same data always gives the same
// confidence range, so a refresh never makes a score flicker.
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

// The runs of one transaction, prepared once so resampling is cheap.
type Prepared = {
  size: number;
  steps: (number | null)[]; minutes: (number | null)[]; switches: (number | null)[];
  firstTime: boolean[]; failed: (boolean | null)[]; positive: (boolean | null)[];
  byHours: { index: number; hours: number }[];
};

// First time right: finished, and not sent back or rejected afterwards.
export const firstTimeRight = (r: Instance) => r.completed && (r.outcome === null || r.outcome === "done");

function prepare(rows: Instance[]): Prepared {
  return {
    size: rows.length,
    steps: winsorise(rows.map((r) => r.steps)),
    minutes: winsorise(rows.map((r) => r.minutes)),
    switches: rows.map((r) => r.switches),
    firstTime: rows.map(firstTimeRight),
    failed: rows.map((r) => (r.reportsErrors ? r.errors > 0 : null)),
    positive: rows.map((r) => r.positive),
    byHours: rows.flatMap((r, index) => (r.hours === null ? [] : [{ index, hours: r.hours }])).sort((a, b) => a.hours - b.hours),
  };
}

type Raw = { steps: number | null; minutes: number | null; dims: Record<Exclude<Dimension, "inclusion">, DimResult> };

// Scores the runs, each counted `times[i]` times (all 1 for the real answer;
// random counts for one bootstrap resample).
function measure(p: Prepared, txn: Transaction, method: Method, prior: number, times: Uint16Array | null): Raw {
  let total = 0, right = 0, nFail = 0, failed = 0, nPos = 0, pos = 0;
  let nSteps = 0, steps = 0, nMin = 0, minutes = 0, nSw = 0, switches = 0;
  for (let i = 0; i < p.size; i++) {
    const k = times ? times[i]! : 1;
    if (!k) continue;
    total += k;
    if (p.firstTime[i]) right += k;
    if (p.failed[i] !== null) { nFail += k; if (p.failed[i]) failed += k; }
    if (p.positive[i] !== null) { nPos += k; if (p.positive[i]) pos += k; }
    const s = p.steps[i], m = p.minutes[i], w = p.switches[i];
    if (s !== null && s !== undefined) { nSteps += k; steps += k * s; }
    if (m !== null && m !== undefined) { nMin += k; minutes += k * m; }
    if (w !== null && w !== undefined) { nSw += k; switches += k * w; }
  }
  // Turnaround uses the 75th percentile, not the average: what three in four
  // people can count on.
  let nHours = 0;
  for (const h of p.byHours) nHours += times ? times[h.index]! : 1;
  let p75: number | null = null;
  if (nHours) {
    let left = Math.ceil(nHours * 0.75);
    for (const h of p.byHours) {
      left -= times ? times[h.index]! : 1;
      if (left <= 0) { p75 = h.hours; break; }
    }
  }

  const enough = (n: number) => n >= method.nMin;
  const none = (n: number): DimResult => ({ score: null, value: null, n });
  const avgSteps = enough(nSteps) ? steps / nSteps : null;
  const avgMinutes = enough(nMin) ? minutes / nMin : null;
  const effortParts = [
    ...(avgSteps === null ? [] : [lowerIsBetter(avgSteps, txn.steps)]),
    ...(avgMinutes === null ? [] : [lowerIsBetter(avgMinutes, txn.minutes)]),
  ];
  const effortN = Math.max(nSteps, nMin);
  const doneShare = total ? (100 * right) / total : 0;
  const failShare = nFail ? (100 * failed) / nFail : 0;
  // With few answers, lean on the journey's own average rather than a fluke.
  const positiveShare = nPos ? (100 * (pos + method.shrinkage * prior)) / (nPos + method.shrinkage) : 0;
  const { floors } = method;
  return {
    steps: avgSteps, minutes: avgMinutes,
    dims: {
      effort: effortParts.length ? { score: effortParts.reduce((a, b) => a + b, 0) / effortParts.length, value: avgSteps ?? avgMinutes, n: effortN } : none(effortN),
      completion: enough(total) ? { score: higherIsBetter(doneShare, floors.completion), value: doneShare, n: total } : none(total),
      speed: enough(nHours) && p75 !== null ? { score: lowerIsBetter(p75, txn.hours), value: p75, n: nHours } : none(nHours),
      reliability: enough(nFail) ? { score: lowerIsBetter(failShare, [floors.reliability[1], floors.reliability[0]]), value: failShare, n: nFail } : none(nFail),
      continuity: enough(nSw) ? { score: lowerIsBetter(switches / nSw, txn.switches), value: switches / nSw, n: nSw } : none(nSw),
      sentiment: enough(nPos) ? { score: higherIsBetter(positiveShare, floors.sentiment), value: (100 * pos) / nPos, n: nPos } : none(nPos),
    },
  };
}

// The weighted average of the dimensions that were measured, and how much of
// the total weight they cover.
export function combine(scores: Partial<Record<Dimension, number | null>>, method: Method): { score: number | null; evidence: number } {
  let sum = 0, weight = 0;
  for (const d of DIMENSIONS) {
    const s = scores[d];
    if (s === null || s === undefined) continue;
    sum += s * method.weights[d];
    weight += method.weights[d];
  }
  const evidence = weight / 100;
  return { score: evidence >= method.minEvidence ? sum / weight : null, evidence };
}

const scoresOf = (dims: Partial<Record<Dimension, DimResult>>) =>
  Object.fromEntries(Object.entries(dims).map(([d, r]) => [d, r!.score])) as Partial<Record<Dimension, number | null>>;

const emptyDims = (): Record<Dimension, DimResult> =>
  Object.fromEntries(DIMENSIONS.map((d) => [d, { score: null, value: null, n: 0 }])) as Record<Dimension, DimResult>;

const peopleIn = (rows: Instance[]) => new Set(rows.map((r) => r.person)).size;

// Scores many random re-draws of the same runs. The middle 95% of the answers
// is the likely range; a wide one means "don't read much into this yet".
// The inclusion score is kept as it is, not re-drawn.
function redraw(p: Prepared, txn: Transaction, method: Method, prior: number, count: number, real: Partial<Record<Dimension, DimResult>>, seed: string): number[] {
  const random = seeded(hash(seed) ^ p.size);
  const times = new Uint16Array(p.size);
  const base = combine(scoresOf(real), method).score ?? 0;
  const samples: number[] = [];
  for (let b = 0; b < count; b++) {
    times.fill(0);
    for (let i = 0; i < p.size; i++) times[Math.floor(random() * p.size)]!++;
    const again = scoresOf(measure(p, txn, method, prior, times).dims);
    // Only dimensions that count in the real answer, so like is compared with like.
    for (const d of DIMENSIONS) if ((real[d]?.score ?? null) === null) again[d] = null;
    again.inclusion = real.inclusion?.score ?? null;
    samples.push(combine(again, method).score ?? base);
  }
  return samples;
}
const GROUP_REDRAWS = 100;

// One transaction's score for each group of one kind (e.g. each location).
// Groups too small to publish come back hidden, with no numbers at all.
export function scoreGroups(rows: Instance[], txn: Transaction, method: Method, prior: number, by: FilterKey) {
  const groups = new Map<string, Instance[]>();
  for (const r of rows) {
    const list = groups.get(r[by]);
    if (list) list.push(r); else groups.set(r[by], [r]);
  }
  return [...groups].map(([value, list]) => {
    const people = peopleIn(list);
    if (people < method.kMin || list.length < method.nMin) return { value, hidden: true as const, score: null, ci: null, n: null, people: null, values: null };
    const prepared = prepare(list);
    const { dims, steps, minutes } = measure(prepared, txn, method, prior, null);
    const { score } = combine(scoresOf(dims), method);
    const ci = score === null ? null : middle95(redraw(prepared, txn, method, prior, GROUP_REDRAWS, dims, `${txn.task}:${by}:${value}`));
    return {
      value, hidden: false as const, score, ci, n: list.length, people,
      values: { steps, minutes, success: dims.completion.value, turnaround: dims.speed.value, errors: dims.reliability.value, satisfaction: dims.sentiment.value },
    };
  });
}

export type TxnScore = { result: TxnResult; samples: number[] | null };

export function scoreTransaction(
  rows: Instance[], txn: Transaction, method: Method, prior: number,
  options: { resamples?: number; inclusion?: boolean } = {},
): TxnScore {
  const detail = { steps: null, minutes: null, weakest: null };
  if (!rows.length) return { result: { task: txn.task, status: "none", n: 0, people: 0, score: null, ci: null, evidence: 0, dims: emptyDims(), detail }, samples: null };
  const people = peopleIn(rows);
  if (people < method.kMin) {
    return { result: { task: txn.task, status: "hidden", n: null, people: null, score: null, ci: null, evidence: 0, dims: emptyDims(), detail }, samples: null };
  }
  const prepared = prepare(rows);
  const raw = measure(prepared, txn, method, prior, null);
  const dims: Record<Dimension, DimResult> = { ...raw.dims, inclusion: { score: null, value: null, n: 0 } };

  // Inclusion: how the worst-served group does compared with everyone. With
  // many small groups, one always comes last by luck, so a group only counts
  // as worse off when even the top of its likely range is below the overall score.
  let weakest: TxnResult["detail"]["weakest"] = null;
  if (options.inclusion !== false) {
    const overall = combine(scoresOf(raw.dims), method).score;
    if (overall !== null && overall > 0) {
      let compared = 0;
      for (const by of GROUP_KEYS) {
        const groups = scoreGroups(rows, txn, method, prior, by).filter((g) => g.score !== null);
        if (groups.length < 2) continue;
        compared += groups.length;
        for (const g of groups) if (g.ci![1] < overall && (!weakest || g.score! < weakest.score)) weakest = { by, value: g.value, score: g.score! };
      }
      if (compared) {
        const parity = weakest ? weakest.score / overall : 1;
        dims.inclusion = { score: higherIsBetter(parity, method.floors.inclusion), value: parity, n: compared };
      }
    }
  }

  const { score, evidence } = combine(scoresOf(dims), method);

  const samples = score !== null && options.resamples ? redraw(prepared, txn, method, prior, options.resamples, dims, txn.task) : null;
  return {
    result: {
      task: txn.task, status: score === null ? "thin" : "measured", n: rows.length, people,
      score, ci: middle95(samples), evidence, dims, detail: { steps: raw.steps, minutes: raw.minutes, weakest },
    },
    samples,
  };
}

export function middle95(samples: number[] | null): Range | null {
  if (!samples?.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return [quantile(sorted, 0.025), quantile(sorted, 0.975)];
}

// How much a journey counts: how many people it reaches, how often (on a log
// scale, so daily tasks don't drown yearly ones), and half as much again if
// it is critical.
export const importance = (j: Journey) => j.reach * Math.log10(1 + j.frequency) * (j.critical ? 1.5 : 1);

export type JourneyScore = { id: string; critical: boolean; importance: number; score: number | null };
export type IndexScore = { score: number | null; weightedMean: number | null; coverage: number; cappedBy: string | null; provisional: boolean };

export function scoreIndex(journeys: JourneyScore[], method: Method): IndexScore {
  let sum = 0, measured = 0, all = 0;
  let worst: JourneyScore | null = null;
  for (const j of journeys) {
    all += j.importance;
    if (j.score === null) continue;
    sum += j.importance * j.score;
    measured += j.importance;
    if (j.critical && (!worst || j.score < worst.score!)) worst = j;
  }
  const coverage = all ? measured / all : 0;
  if (!measured) return { score: null, weightedMean: null, coverage, cappedBy: null, provisional: true };
  const weightedMean = sum / measured;
  const ceiling = worst ? worst.score! + method.cap : Infinity;
  return {
    score: Math.min(weightedMean, ceiling), weightedMean, coverage,
    cappedBy: ceiling < weightedMean ? worst!.id : null,
    provisional: coverage < method.provisionalBelow,
  };
}

// A journey is its transactions, weighted by how often each is used.
export function scoreJourney(parts: { n: number | null; score: number | null }[]): number | null {
  let sum = 0, volume = 0;
  for (const p of parts) {
    if (p.score === null || !p.n) continue;
    sum += p.n * p.score;
    volume += p.n;
  }
  return volume ? sum / volume : null;
}
