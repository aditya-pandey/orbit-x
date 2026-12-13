// Tasks as cards: its Flow, its direction and its line over twelve weeks,
// then the check that loses the most moments. Pick a card to read every
// check against the task's promise.

import { el, formatNumber } from "/app/console.js";
import { CHECK_INFO, frictionWords, gainOf, hint, LETTER_INFO, measureText, pct, stateOf, stateTag, targetText } from "/app/ex.js";
import { beforeName, linkTo } from "/app/filters.js";
import { spark } from "/app/charts.js";
import { scoreChange } from "/app/measures.js";
import { dataTable } from "/app/table.js";

const PROMISED = { steps: "steps", oneApp: "switches", time: "minutes", turnaround: "hours" };

// A task's checks as rows, in FLOW order. A check the task promises nothing
// for (no turnaround on a payslip) isn't one of its checks.
// Yes/no checks already say it all in "Within promise", so "Now" is left
// empty for them rather than repeating a rate in other words.
const YES_NO = new Set(["completion", "reliability", "sentiment"]);

function rowsOf(t) {
  return Object.entries(CHECK_INFO).flatMap(([key, info]) => {
    if (PROMISED[key] && t.promise?.[PROMISED[key]] === undefined) return [];
    const c = t.checks?.[key] ?? { score: null, n: 0, failed: 0, lost: 0 };
    const value = info.measure ? t.dims?.[info.measure]?.value ?? null : null;
    return [{ key, stage: info.stage, name: info.name, measure: info.measure, ...c, now: info.measure && !YES_NO.has(info.measure) ? measureText(info.measure, value) : null, promise: info.measure ? targetText(info.measure, t.promise) : "No ticket within 2 days" }];
  });
}

// Every check of one task: the value now, the promise, the share of moments
// within it, and how many moments were lost there first.
export function againstTarget(t) {
  return dataTable({
    caption: `${t.name}: each check against its promise`, rows: rowsOf(t),
    columns: [
      { key: "name", name: "Check", cell: (r) => {
        const s = el("span", "check-name");
        s.append(el("b", "check-letter", r.stage === "word" ? "”" : r.stage), r.name);
        hint(s, () => [`${r.stage === "word" ? "" : `${r.stage}: `}${LETTER_INFO[r.stage].name}`, LETTER_INFO[r.stage].question]);
        return s;
      } },
      { key: "now", name: "Now", num: true, extra: true, cell: (r) => r.now },
      { key: "promise", name: "Promise", num: true, cell: (r) => r.promise },
      { key: "score", name: "Within promise", num: true, about: "Share of moments where it was measured", cell: (r) => {
        if (r.key === "noTicket") return el("span", "none", "Not measured yet");
        if (r.score === null) return el("span", "none", r.n ? `${formatNumber(r.n)} of 30 needed` : "No data");
        const v = el("strong", "", pct(r.score));
        hint(v, () => [r.name, `${pct(r.score)} of ${formatNumber(r.n)} moments kept the promise`, `${formatNumber(r.failed)} missed it`]);
        return v;
      } },
      { key: "lost", name: "Lost here", num: true, about: "Moments lost first at this check, reading FLOW left to right", cell: (r) => (r.key === "noTicket" || r.score === null ? null : formatNumber(r.lost)) },
    ],
  });
}

// The check that loses the most moments first: where to look.
function furthest(t) {
  return rowsOf(t).filter((r) => r.lost > 0).sort((a, b) => b.lost - a.lost)[0] ?? null;
}

const SORTS = [
  ["score", "Lowest Flow", (a, b) => a.score - b.score],
  ["change", "Biggest drop", (a, b) => (a.change?.diff ?? Infinity) - (b.change?.diff ?? Infinity)],
  ["volume", "Highest volume", (a, b) => b.n - a.n],
  ["name", "Name", (a, b) => a.name.localeCompare(b.name)],
];

function detail(t, report, filters) {
  const box = el("section", "task-detail");
  box.id = `task-${t.task.replace(/[^a-z0-9]+/gi, "-")}`;
  const head = el("div", "block-head");
  const open = el("a", "", "Drop-off and groups");
  open.href = linkTo("/app/journeys", filters, { id: t.journeyId, task: t.task });
  head.append(el("h3", "", `${t.name}: each check against its promise`), open);
  box.append(head, againstTarget(t));
  const best = report.friction.find((f) => f.task === t.task);
  if (best) {
    const go = el("a", "btn secondary sm", "See how to improve this");
    go.href = linkTo("/app/friction", filters, { task: t.task, measure: best.dimension });
    const foot = el("div", "block-foot");
    foot.append(el("p", "", `Biggest gain: ${frictionWords(best).title.toLowerCase()}, +${gainOf(best).toFixed(1)} points of Flow`), go);
    box.append(foot);
  }
  return box;
}

// A card says three things: its Flow, which way it is going, and what to
// look at first, in words. Every number behind it opens under the card.
function taskCard(t, report, filters) {
  const b = el("button", "task-card");
  b.type = "button";
  const name = el("span", "task-card-name", t.name);
  name.append(el("small", "", t.journey));
  const moved = scoreChange(t.change);
  const score = el("span", "task-card-score");
  score.append(el("strong", "", pct(t.score)), stateTag(t.score));
  const line = spark(report.trend.map((p) => p.byTask?.[t.task] ?? null), { width: 110, height: 34, least: 20 });
  const gap = el("span", "task-card-gap");
  const worst = furthest(t);
  gap.append(worst ? `Look at: ${CHECK_INFO[worst.key].look}` : "Every moment flowed");
  // A change is named only when it is bigger than chance.
  if (moved.tone) gap.append(el("span", `delta ${moved.tone}`, moved.text));
  b.append(name, score, line, gap);
  b.setAttribute("aria-label", `${t.name}, ${t.journey}. Flow ${pct(t.score)}, ${stateOf(t.score).text.toLowerCase()}. ${moved.text} against the ${beforeName(filters)}. Show every check`);
  return b;
}

// tasks: scored transactions with journeyId and journey added. report: the
// index report (for the trend and the opportunities).
export function taskCards(tasks, report, filters) {
  const grid = el("div", "task-cards");
  let by = "score", picked = null;
  const draw = () => {
    const order = SORTS.find(([key]) => key === by)[2];
    grid.replaceChildren(...[...tasks].sort(order).flatMap((t) => {
      const b = taskCard(t, report, filters);
      const isOpen = picked === t.task;
      b.setAttribute("aria-expanded", String(isOpen));
      b.addEventListener("click", () => { picked = isOpen ? null : t.task; draw(); if (!isOpen) grid.querySelector(".task-detail")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
      if (!isOpen) return [b];
      const d = detail(t, report, filters);
      b.setAttribute("aria-controls", d.id);
      return [b, d];
    }));
    if (picked) grid.querySelector('[aria-expanded="true"]')?.focus({ preventScroll: true });
  };
  // Pick the number of columns so the last row is full when it can be:
  // 10 cards read better as 5 + 5 than 4 + 4 + 2. Cards may narrow from
  // 238px to 212px for that, and never past it.
  const fit = () => {
    const width = grid.clientWidth, n = tasks.length;
    if (!width || !n) return;
    const GAP = 14, fits = (c, min) => c * min + (c - 1) * GAP <= width;
    const ideal = Math.max(1, Math.floor((width + GAP) / (238 + GAP)));
    const empty = (c) => (c - (n % c)) % c;
    const options = [ideal + 1, ideal, ideal - 1].filter((c) => c >= 1 && c <= n && fits(c, 212) && (c >= 2 || ideal === 1));
    const best = options.reduce((a, c) => (empty(c) < empty(a) || (empty(c) === empty(a) && c === ideal) ? c : a), options.includes(ideal) ? ideal : options[0]);
    grid.style.gridTemplateColumns = `repeat(${best}, minmax(0, 1fr))`;
  };
  new ResizeObserver(fit).observe(grid);
  const select = el("select");
  select.setAttribute("aria-label", "Sort tasks by");
  select.append(...SORTS.map(([key, name]) => new Option(name, key)));
  select.addEventListener("change", () => { by = select.value; draw(); });
  const sort = el("label", "pick-by");
  sort.append("Sort by ", select);
  draw();
  return { grid, sort };
}
