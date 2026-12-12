// Graph: how far the same people reach across apps. Sizes and overlaps only;
// no one person can be opened.

import { el, formatNumber } from "/app/console.js";
import { askDays, blank, drawFilters, withFilters } from "/app/filters.js";
import { card, network, rankedBars, tile } from "/app/charts.js";

const $ = (id) => document.getElementById(id);
const wide = (node, size) => { node.classList.add(size); return node; };

withFilters(async (filters, go) => {
  const report = await askDays("graph", filters);
  drawFilters($("filters"), filters, null, go, { custom: false });
  const content = $("content");
  if (!report.apps.length || report.people === null) return blank(content, "Nothing to join yet", `This fills in once ${report.method.kMin} people have used a connected app.`, { label: "Connect an app", href: "/app/connect" });
  const many = report.spread.filter((s) => s.apps > 1).reduce((n, s) => n + (s.people ?? 0), 0);
  const nameOf = (id) => report.apps.find((a) => a.id === id).name;
  const side = el("div", "w4 side");
  side.append(
    card("Apps per person", null, rankedBars(report.spread.map((s) => ({ name: `${s.apps} ${s.apps === 1 ? "app" : "apps"}`, value: s.people ?? 0, text: s.people === null ? "under 10" : formatNumber(s.people) })))),
    card("People in both", null, rankedBars(report.links.filter((l) => l.people).sort((a, b) => b.people - a.people).slice(0, 6).map((l) => ({ name: nameOf(l.from), sub: `and ${nameOf(l.to)}`, value: l.people })))),
  );
  content.className = "board";
  content.replaceChildren(
    wide(tile({ name: "People seen", value: formatNumber(report.people), note: `Across ${report.apps.length} apps` }), "w3"),
    wide(tile({ name: "Use more than one app", value: `${Math.round((100 * many) / report.people)}%`, note: `${formatNumber(many)} people` }), "w3"),
    wide(tile({ name: "Matched to a known employee", value: report.identified === null ? "–" : `${Math.round(report.identified * 100)}%`, note: "Of the people seen" }), "w3"),
    wide(tile({ name: "Apps joined", value: formatNumber(report.apps.length), note: `Most used: ${[...report.apps].sort((a, b) => (b.people ?? 0) - (a.people ?? 0))[0].name}` }), "w3"),
    wide(card("The same people, across apps", "Thicker means more people in both", network(report)), "w8"),
    side,
  );
});
