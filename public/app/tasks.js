// Tasks as cards: one score, its direction and its line over twelve weeks,
// then the one measure furthest from its target. Pick a card to read every
// measure against its target.

import { el, formatNumber } from "/app/console.js";
import { frictionWords, gainOf, hint, measureText, minutes, stateOf, stateTag, targetState, targetTag, targetText, whole } from "/app/ex.js";
import { beforeName, linkTo } from "/app/filters.js";
import { ABOUT, DIMENSIONS, spark } from "/app/charts.js";
import { MEASURES, scoreChange } from "/app/measures.js";
import { dataTable } from "/app/table.js";

// Where a value sits between its worst and its target, 0 to 100.
const place = (value, [target, worst]) => 100 * Math.max(0, Math.min(1, (worst - value) / (worst - target)));

// A task's measures as rows. The steps score also counts time, so time gets its own line.
function rowsOf(t) {
  return Object.keys(DIMENSIONS).flatMap((key) => {
    const r = { key, name: DIMENSIONS[key], about: ABOUT[key], ...t.dims[key] };
    if (key !== "effort") return [{ ...r, now: measureText(key, r.value), target: targetText(key, t.targets) }];
    const steps = t.detail.steps, time = t.detail.minutes;
    return [
      { ...r, value: steps, score: steps === null ? r.score : place(steps, t.targets.steps), now: measureText(key, steps), target: targetText(key, t.targets) },
      { key: "minutes", name: "Avg. time", about: MEASURES.minutes.about, n: r.n, value: time, score: time === null ? r.score : place(time, t.targets.minutes), now: time === null ? null : minutes(time), target: minutes(t.targets.minutes[0]) },
    ];
  });
}

// Every measure of one task: current value, target, and how it is doing.
export function againstTarget(t) {
  return dataTable({
    caption: `${t.name}: current values against targets`, rows: rowsOf(t),
    columns: [
      { key: "name", name: "Measure", cell: (r) => { const s = el("span", "", r.name); hint(s, () => [r.name, r.about]); return s; } },
      { key: "now", name: "Current", num: true, cell: (r) => (r.value === null ? null : el("strong", "", r.now)) },
      { key: "target", name: "Target", num: true, cell: (r) => r.target },
      { key: "state", name: "Status", cell: (r) => {
        if (r.value === null) return el("span", "none", r.n ? `${formatNumber(r.n)} of 30 needed` : "No data");
        const tag = targetTag(r.score);
        hint(tag, () => [`${r.name}: ${targetState(r.score).text.toLowerCase()}`, `${r.now} now, target ${r.target}`,
          r.score >= 99.5 ? "" : `${whole(r.score)} of 100 on the way from the worst expected value (0) to the target (100)`]);
        return tag;
      } },
    ],
  });
}

// The measured value furthest from its target: where to look first.
function furthest(t) {
  const measured = rowsOf(t).filter((r) => r.value !== null && r.score !== null);
  return measured.sort((a, b) => a.score - b.score)[0] ?? null;
}

const SORTS = [
  ["score", "Lowest score", (a, b) => a.score - b.score],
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
  head.append(el("h3", "", `${t.name}: current against target`), open);
  box.append(head, againstTarget(t));
  const best = report.friction.find((f) => f.task === t.task);
  if (best) {
    const go = el("a", "btn secondary sm", "See how to improve this");
    go.href = linkTo("/app/friction", filters, { task: t.task, measure: best.dimension });
    const foot = el("div", "block-foot");
    foot.append(el("p", "", `Biggest gain: ${frictionWords(best).title.toLowerCase()}, +${gainOf(best).toFixed(1)} points`), go);
    box.append(foot);
  }
  return box;
}

// A card says three things: the score, which way it is going, and what to
// look at first, in words. Every number behind it opens under the card.
function taskCard(t, report, filters) {
  const b = el("button", "task-card");
  b.type = "button";
  const name = el("span", "task-card-name", t.name);
  name.append(el("small", "", t.journey));
  const moved = scoreChange(t.change);
  const score = el("span", "task-card-score");
  score.append(el("strong", "", whole(t.score)), stateTag(t.score));
  const line = spark(report.trend.map((p) => p.byTask?.[t.task] ?? null), { width: 110, height: 34, least: 20 });
  const gap = el("span", "task-card-gap");
  const worst = furthest(t);
  gap.append(worst && worst.score < 99.5 ? `Look at: ${worst.name.toLowerCase()}` : "Every measure on target");
  // A change is named only when it is bigger than chance.
  if (moved.tone) gap.append(el("span", `delta ${moved.tone}`, moved.text));
  b.append(name, score, line, gap);
  b.setAttribute("aria-label", `${t.name}, ${t.journey}. Score ${whole(t.score)}, ${stateOf(t.score).text.toLowerCase()}. ${moved.text} against the ${beforeName(filters)}. Show every measure`);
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
