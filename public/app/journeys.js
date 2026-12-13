// Journeys: all of them in one table, or one in detail (?id=pay&task=...).

import { el, formatNumber } from "/app/console.js";
import { frictionWords, gainOf, hint, pct, readable } from "/app/ex.js";
import { ask, blank, drawFilters, groupName, labelFor, linkTo, tooSmall, useLabels, whoName, withFilters } from "/app/filters.js";
import { ABOUT, card, rankedBars, spark } from "/app/charts.js";
import { ABOUT_TASKS, changeTag, MEASURES, measuresCard, scoreChange } from "/app/measures.js";
import { dataTable, scoreCell } from "/app/table.js";
import { againstTarget } from "/app/tasks.js";

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
const wide = (node, size) => { node.classList.add(size); return node; };

// ---------- Every journey ----------

function list(report, filters) {
  const scored = report.journeys.filter((j) => j.score !== null);
  const measure = (key) => ({ key, name: MEASURES[key].name, about: MEASURES[key].about, num: true, high: MEASURES[key].lower, sort: (j) => j.metrics[key]?.value ?? null, cell: (j) => (j.metrics[key] ? MEASURES[key].format(j.metrics[key].value) : null) });
  const table = dataTable({
    caption: "Employee journeys", rows: scored, sortBy: "score",
    columns: [
      { key: "name", name: "Journey", sort: (j) => j.name, cell: (j) => { const a = el("a", "", j.name); a.href = linkTo("/app/journeys", filters, { id: j.id }); a.append(el("small", "", j.critical ? "Critical journey" : j.goal)); return a; } },
      { key: "score", name: "Flow", num: true, term: "flow", sort: (j) => j.score, cell: (j) => scoreCell(j.score) },
      { key: "delivery", name: "Delivery", num: true, extra: true, term: "delivery", sort: (j) => j.delivery, cell: (j) => pct(j.delivery) },
      { key: "ease", name: "Ease", num: true, extra: true, term: "ease", sort: (j) => j.ease, cell: (j) => pct(j.ease) },
      { key: "change", name: "Change", num: true, about: "Against the period before", sort: (j) => j.change?.diff ?? null, cell: (j) => changeTag(scoreChange(j.change)) },
      { key: "trend", name: "12 weeks", extra: true, cell: (j) => spark(report.trend.map((p) => p.journeys[j.id] ?? null), { width: 110, height: 30, least: 20 }) },
      { key: "n", name: "Moments", num: true, high: true, about: "One person trying to get one thing done. Trying again the same day is the same moment", sort: (j) => j.n, cell: (j) => formatNumber(j.n) },
      measure("success"), measure("turnaround"), measure("errors"), measure("satisfaction"),
    ],
  });
  const waiting = report.journeys.filter((j) => j.score === null);
  const parts = scored.length ? [card("Employee journeys", `${scored.length} of ${report.journeys.length} have enough data`, table)] : [];
  if (waiting.length) {
    const box = el("div", "waiting");
    for (const j of waiting) { const a = el("a", "", j.name); a.href = linkTo("/app/journeys", filters, { id: j.id }); hint(a, () => [j.name, j.moments ? `${formatNumber(j.moments)} moments, too few for a share yet` : `Needs signals from ${j.systems}`]); box.append(a); }
    parts.push(card("Not enough data yet", null, box));
  }
  return parts;
}

// ---------- One task inside a journey ----------

function dropOff(t) {
  const { shown, other } = t.stops;
  if (!shown.length) return el("p", "quiet-note", "No single step loses enough people to show.");
  const name = (step) => readable(step).replace(/^./, (c) => c.toUpperCase());
  return rankedBars([...shown.map((s) => ({ name: name(s.step), value: s.runs })), ...(other ? [{ name: "Other steps", value: other, colour: "#A5AAEC" }] : [])]);
}

let by = "persona";
function breakdown(t) {
  const ways = t.groups.filter((g) => g.groups.filter((x) => x.score !== null).length > 1);
  if (!ways.length) return card("Breakdown", null, el("p", "quiet-note", "No two groups are large enough to compare."));
  const body = el("div");
  const select = el("select");
  select.setAttribute("aria-label", "Break down by");
  select.append(...ways.map((w) => new Option(groupName(w.by), w.by)));
  const draw = () => {
    const { groups } = ways.find((w) => w.by === by) ?? ways[0];
    const v = (key, name, about, format) => ({ key, name, about, num: true, high: key !== "success" && key !== "satisfaction", sort: (g) => g.values[key], cell: (g) => (g.values[key] === null ? null : format(g.values[key])) });
    const hidden = groups.filter((g) => g.score === null).length;
    body.replaceChildren(dataTable({
      caption: `${t.name} by ${groupName(by).toLowerCase()}`, rows: groups.filter((g) => g.score !== null), sortBy: "score",
      columns: [
        { key: "name", name: groupName(by), sort: (g) => labelFor(by, g.value), cell: (g) => labelFor(by, g.value) },
        { key: "score", name: "Flow", num: true, term: "flow", sort: (g) => g.score, cell: (g) => scoreCell(g.score) },
        { key: "n", name: "Moments", num: true, high: true, sort: (g) => g.n, cell: (g) => formatNumber(g.n) },
        v("success", "Success rate", ABOUT.completion, MEASURES.success.format), v("minutes", "Avg. time", MEASURES.minutes.about, MEASURES.minutes.format),
        v("turnaround", "Turnaround", ABOUT.speed, MEASURES.turnaround.format), v("errors", "Error rate", ABOUT.reliability, MEASURES.errors.format), v("satisfaction", "Satisfaction", ABOUT.sentiment, MEASURES.satisfaction.format),
      ],
    }), ...(hidden ? [el("p", "quiet-note", `${hidden} ${hidden === 1 ? "group is" : "groups are"} too small to show.`)] : []));
  };
  if (!ways.some((w) => w.by === by)) by = ways[0].by;
  select.value = by;
  select.addEventListener("change", () => { by = select.value; draw(); });
  draw();
  const label = el("label", "pick-by");
  label.append("Break down by ", select);
  return card("Breakdown", label, body);
}

function taskParts(t, report, filters) {
  if (t.score === null) {
    const why = t.status === "none" ? `${t.system} sends no signals for this yet.` : t.status === "hidden" ? `Fewer than ${report.method.kMin} people, so nothing is shown.` : `${formatNumber(t.n)} moments so far. Flow needs ${report.method.nMin}.`;
    return [card(t.name, null, el("p", "quiet-note", why))];
  }
  const best = report.friction.find((f) => f.task === t.task);
  const target = card("Each check against its promise", null, againstTarget(t));
  if (best) {
    const go = el("a", "btn secondary sm", "See how to improve this");
    go.href = linkTo("/app/friction", filters, { task: t.task, measure: best.dimension });
    const foot = el("div", "block-foot");
    foot.append(el("p", "", `Biggest gain: ${frictionWords(best).title.toLowerCase()}, +${gainOf(best).toFixed(1)} points of Flow`), go);
    target.append(foot);
  }
  return [wide(target, "w7"), wide(card("Drop-off by step", "Tasks not finished", dropOff(t)), "w5"), breakdown(t)];
}

// ---------- One journey ----------

function one(report, filters) {
  const { journey: j } = report;
  if (!report.transactions.length) {
    const box = el("div");
    blank(box, "No data yet", `This journey needs signals from ${j.systems}.`, { label: "Connect an app", href: "/app/connect" });
    return [box];
  }
  const parts = [];
  if (j.score !== null) parts.push(measuresCard({ metrics: report.metrics, trend: report.trend, score: j.score, change: j.change, kpis: j.kpis }, filters));
  const wanted = new URLSearchParams(location.search).get("task");
  const tasks = report.transactions;
  let open = tasks.find((t) => t.task === wanted) ?? tasks.find((t) => t.score !== null) ?? tasks[0];
  const area = el("div", "board");
  const tabs = el("div", "task-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Task");
  const draw = () => {
    tabs.replaceChildren(...tasks.map((t) => {
      const b = el("button", "task-tab", t.name);
      b.type = "button";
      b.setAttribute("aria-pressed", String(t === open));
      b.append(el("small", "", t.score === null ? "No Flow yet" : `Flow ${pct(t.score)}`));
      b.addEventListener("click", () => {
        open = t;
        const q = new URLSearchParams(location.search);
        q.set("task", t.task);
        history.replaceState(null, "", `${location.pathname}?${q}`);
        draw();
      });
      return b;
    }));
    area.replaceChildren(...taskParts(open, report, filters));
  };
  draw();
  return [...parts, tabs, area];
}

withFilters(async (filters, go, current) => {
  const content = $("content");
  if (id) {
    const report = await ask(`journeys/${encodeURIComponent(id)}`, filters);
    if (!current()) return;
    useLabels(report.method);
    drawFilters($("filters"), filters, report.choices, go);
    $("title").textContent = report.journey.name;
    document.title = document.title.replace(/^.*? ·/, `${report.journey.name} ·`);
    document.querySelector(".back")?.remove();
    const back = el("a", "back", "← Scorecard");
    back.href = linkTo("/app/journeys", filters);
    document.querySelector(".page-header").before(back);
    if (report.hidden) return tooSmall(content, report, filters);
    content.className = "board";
    content.replaceChildren(...one(report, filters));
    return;
  }
  const report = await ask("index", filters);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, report.choices, go);
  $("title").textContent = whoName(filters) ? `Scorecard: ${whoName(filters)}` : "Scorecard";
  if (report.hidden) return tooSmall(content, report, filters);
  if (!report.runs) return blank(content, "No data yet", "Journeys fill in once apps send task signals.", { label: "Connect an app", href: "/app/connect" });
  content.className = "board";
  content.replaceChildren(...list(report, filters));
}, ["id", "task"]);
