// Activity (the Pulse tool): how much work happens, when, and how it ends.

import { el, formatNumber } from "/app/console.js";
import { hint, minutes } from "/app/ex.js";
import { ask, blank, drawFilters, linkTo, tooSmall, useLabels, whoName, withFilters } from "/app/filters.js";
import { card, CHANNELS, dailyChart, hourName, legend, tile, weekGrid } from "/app/charts.js";
import { ABOUT_TASKS, MEASURES } from "/app/measures.js";
import { dataTable, valueCell } from "/app/table.js";

const $ = (id) => document.getElementById(id);
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const wide = (node, size) => { node.classList.add(size); return node; };

function busiest(week) {
  let best = { n: -1 };
  week.forEach((hours, d) => hours.forEach((n, h) => { if (n !== null && n > best.n) best = { n, d, h }; }));
  return best.n > 0 ? { name: `${DAYS[best.d].slice(0, 3)} ${hourName(best.h)}`, n: best.n } : { name: "–", n: 0 };
}

const OUTCOMES = [{ name: "Successful", colour: "#4A50C8" }, { name: "Sent back or rejected", colour: "#A5AAEC" }, { name: "Not finished", colour: "#DE6758" }];
function outcome(t) {
  const box = el("div", "finish");
  const parts = [t.rightFirstTime, t.finished - t.rightFirstTime, t.runs - t.finished];
  const words = OUTCOMES.map((o, i) => `${o.name}: ${Math.round((100 * parts[i]) / t.runs)}%`);
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", words.join(", "));
  parts.forEach((n) => { const i = el("i"); i.style.width = `${(100 * n) / t.runs}%`; box.append(i); });
  hint(box, () => [t.name, ...words]);
  return box;
}

const table = (tasks, filters) => dataTable({
  caption: "Tasks by volume and outcome", rows: tasks, sortBy: "runs", descending: true,
  columns: [
    { key: "name", name: "Task", sort: (t) => t.name, cell: (t) => { const a = el("a", "", t.name); a.href = linkTo("/app/journeys", filters, { id: t.journeyId, task: t.task }); return a; } },
    { key: "runs", name: "Volume", num: true, high: true, about: ABOUT_TASKS, sort: (t) => t.runs, cell: (t) => formatNumber(t.runs) },
    { key: "outcome", name: "Outcome", cell: outcome },
    { key: "success", name: "Success rate", num: true, about: MEASURES.success.about, sort: (t) => t.rightFirstTime / t.runs, cell: (t) => `${Math.round((100 * t.rightFirstTime) / t.runs)}%` },
    { key: "minutes", name: "Avg. time", num: true, high: true, about: MEASURES.minutes.about, sort: (t) => t.minutes?.value ?? null, cell: (t) => valueCell(t.minutes && minutes(t.minutes.value)) },
    { key: "target", name: "Promised time", num: true, cell: (t) => t.minutes?.target == null ? null : minutes(t.minutes.target) },
    { key: "satisfaction", name: "Satisfaction", num: true, about: MEASURES.satisfaction.about, sort: (t) => t.satisfaction, cell: (t) => (t.satisfaction === null ? null : `${Math.round(t.satisfaction)}%`) },
  ],
});

withFilters(async (filters, go, current) => {
  const report = await ask("pulse", filters);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, report.choices, go);
  $("title").textContent = whoName(filters) ? `Usage: ${whoName(filters)}` : "Usage";
  const content = $("content");
  if (report.hidden) return tooSmall(content, report, filters);
  if (!report.runs) return blank(content, "No data yet", "Tasks appear here once apps send signals.", { label: "Connect an app", href: "/app/connect" });
  const right = report.tasks.reduce((n, t) => n + t.rightFirstTime, 0), runs = report.tasks.reduce((n, t) => n + t.runs, 0);
  const peak = busiest(report.week);
  content.className = "board";
  content.replaceChildren(
    wide(tile({ name: "Tasks", value: formatNumber(report.runs), note: `${formatNumber(Math.round(report.runs / report.days))} a day` }), "w3"),
    wide(tile({ name: "People", value: formatNumber(report.people), note: `${(report.runs / Math.max(1, report.people)).toFixed(1)} tasks each` }), "w3"),
    wide(tile({ name: "Success rate", value: `${Math.round((100 * right) / Math.max(1, runs))}%`, note: `${formatNumber(right)} of ${formatNumber(runs)} tasks` }), "w3"),
    wide(tile({ name: "Busiest hour", value: peak.name, note: peak.n ? `${formatNumber(peak.n)} tasks in that hour` : null }), "w3"),
    wide(card("Tasks a day", null, dailyChart(report.daily, CHANNELS, { noun: "Tasks", height: 270 })), "w7"),
    wide(card("Busiest times", null, weekGrid(report.week)), "w5"),
    card("Tasks", legend(OUTCOMES), table(report.tasks, filters)),
  );
});
