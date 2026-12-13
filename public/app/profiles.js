// Groups (the Profiles tool): the same journeys, compared across the
// workforce. Only groups, never a person.

import { el, formatNumber } from "/app/console.js";
import { whole } from "/app/ex.js";
import { ask, blank, drawFilters, groupName, labelFor, linkTo, useLabels, withFilters } from "/app/filters.js";
import { card, scoreGrid, scoreKey } from "/app/charts.js";

const $ = (id) => document.getElementById(id);
const WAYS = ["persona", "location", "shift", "grade", "language", "channel"];
let by = "persona";

function comparison(report, filters) {
  const picker = el("div", "segmented picker");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Compare by");
  const body = el("div");
  const ways = WAYS.filter((key) => report.groups.some((g) => g.by === key));
  if (!ways.includes(by)) by = ways[0];
  const draw = () => {
    const groups = report.groups.filter((g) => g.by === by).sort((a, b) => (a.index ?? 999) - (b.index ?? 999));
    const rowOf = (g, name, href) => ({ name, href, sub: g.people ? `${formatNumber(g.people)} people` : "", total: g.index, cells: report.journeys.map((j) => g.journeys[j.id] ?? null) });
    body.replaceChildren(scoreGrid({
      corner: groupName(by), columns: report.journeys.map((j) => j.name), totalName: "Flow",
      rows: [...groups.map((g) => rowOf(g, labelFor(by, g.value), linkTo("/app", { ...filters, only: { [by]: g.value } }))), rowOf(report.everyone, "Everyone")],
      tip: (row, i, score) => [`${row.name}: ${report.journeys[i].name}`, score === null ? "Not enough moments for a share" : `${whole(score)}% flowed. Everyone: ${whole(report.everyone.journeys[report.journeys[i].id])}`],
    }));
    for (const b of picker.children) b.setAttribute("aria-pressed", String(b.dataset.by === by));
  };
  picker.append(...ways.map((key) => {
    const b = el("button", "", groupName(key));
    b.type = "button";
    b.dataset.by = key;
    b.addEventListener("click", () => { by = key; draw(); });
    return b;
  }));
  draw();
  return card("Flow by group and journey", scoreKey(), picker, body, el("p", "quiet-note", "Lowest first. Pick a group to open its overview. A blank square means too little data."));
}

withFilters(async (filters, go, current) => {
  const report = await ask("profiles", filters);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, null, go);
  const content = $("content");
  if (!report.people || !report.groups.length) return blank(content, "No groups yet", `Groups show once ${report.method.kMin} people have been seen.`, { label: "Connect an app", href: "/app/connect" });
  content.className = "board";
  content.replaceChildren(comparison(report, filters));
});
