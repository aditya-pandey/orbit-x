// Traffic: who opens the apps, how often, and which screens. A view is one
// screen opened; a visit is one sitting, ending after 30 quiet minutes
// (the same words as Adobe Analytics and Google Analytics). Groups only: the
// server blanks anything about fewer than 10 people (src/ex/traffic.ts).

import { el, formatNumber } from "/app/console.js";
import { minutes } from "/app/ex.js";
import { ask, blank, drawFilters, groupName, labelFor, tooSmall, useLabels, whoName, withFilters } from "/app/filters.js";
import { card, CHANNELS, dailyChart, rankedBars, tile, weekGrid } from "/app/charts.js";
import { dataTable } from "/app/table.js";

const $ = (id) => document.getElementById(id);
const wide = (node, size) => { node.classList.add(size); return node; };
const screenName = (path) => (path === "/" ? "Home" : path);
const share = (part, whole) => (whole ? `${Math.round((100 * part) / whole)}%` : "–");
const each = (n, d) => (d ? (n / d).toFixed(1) : "–");

const ABOUT = {
  views: "Screens opened. Opening the same screen twice counts twice.",
  people: "Different people who opened this screen",
  entries: "Visits that began on this screen",
  exits: "Visits that ended on this screen",
};

const screensTable = (screens) => dataTable({
  caption: "Most viewed screens", rows: screens, sortBy: "views", descending: true,
  columns: [
    { key: "screen", name: "Screen", sort: (s) => s.screen, cell: (s) => screenName(s.screen) },
    { key: "views", name: "Views", num: true, high: true, about: ABOUT.views, sort: (s) => s.views, cell: (s) => formatNumber(s.views) },
    { key: "people", name: "People", num: true, high: true, about: ABOUT.people, sort: (s) => s.people, cell: (s) => formatNumber(s.people) },
    { key: "entries", name: "Entries", num: true, high: true, extra: true, about: ABOUT.entries, sort: (s) => s.entries, cell: (s) => formatNumber(s.entries) },
    { key: "exits", name: "Exits", num: true, high: true, extra: true, about: ABOUT.exits, sort: (s) => s.exits, cell: (s) => formatNumber(s.exits) },
  ],
});

// What the table leaves out, in words, so its rows never look like the whole.
function otherLine(other) {
  if (!other) return null;
  const screens = other.screens === 1 ? "1 more screen" : `${formatNumber(other.screens)} more screens`;
  const text = other.views === null
    ? `${screens}, each opened by fewer than 10 people.`
    : `${screens} with ${formatNumber(other.views)} views between them, not listed: fewer than 10 people each, or past the top 15.`;
  return el("p", "block-foot", text);
}

// People in each group. Groups under 10 people are counted, never shown.
function groupBars(list, by) {
  const open = list.filter((g) => g.people !== null);
  const closed = list.length - open.length;
  const box = el("div");
  if (open.length) {
    box.append(rankedBars(open.map((g) => ({
      name: labelFor(by, g.value), value: g.people, text: formatNumber(g.people),
      tip: [labelFor(by, g.value), `${formatNumber(g.people)} people`, `${formatNumber(g.visits)} visits, ${each(g.visits, g.people)} each`],
    }))));
  }
  if (closed) box.append(el("p", "block-foot", `${closed === 1 ? "1 more group" : `${closed} more groups`} with fewer than 10 people.`));
  if (!open.length && !closed) box.append(el("p", "muted", "Not known yet: people's details arrive from One App's server."));
  return box;
}

function appBars(apps) {
  const open = apps.filter((a) => a.people !== null);
  const box = el("div");
  const nameOf = (key) => CHANNELS.find((c) => c.key === key)?.name ?? key;
  if (open.length) {
    box.append(rankedBars(open.map((a) => ({
      name: nameOf(a.channel), value: a.views, text: formatNumber(a.views),
      colour: CHANNELS.find((c) => c.key === a.channel)?.colour,
      tip: [nameOf(a.channel), `${formatNumber(a.people)} people`, `${formatNumber(a.visits)} visits`, `${formatNumber(a.views)} views`],
    }))));
  }
  const closed = apps.length - open.length;
  if (closed) box.append(el("p", "block-foot", `${closed === 1 ? "1 more device" : `${closed} more devices`} with fewer than 10 people.`));
  return box;
}

withFilters(async (filters, go, current) => {
  const report = await ask("traffic", filters);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, report.choices, go);
  $("title").textContent = whoName(filters) ? `Traffic: ${whoName(filters)}` : "Traffic";
  const content = $("content");
  if (report.hidden) return tooSmall(content, report, filters, "have opened a connected app");
  if (!report.visits) return blank(content, "No visits yet", "Visits appear here once a connected app sends screen views.", { label: "Connect an app", href: "/app/connect" });
  content.className = "board";
  content.replaceChildren(
    wide(tile({ name: "People", value: formatNumber(report.people), note: report.returning === null ? null : `${share(report.returning, 1)} came back on another day` }), "w3"),
    wide(tile({ name: "Visits", value: formatNumber(report.visits), note: `${each(report.visits, report.people)} per person` }), "w3"),
    wide(tile({ name: "Views", value: formatNumber(report.views), note: `${each(report.views, report.visits)} screens per visit` }), "w3"),
    wide(tile({ name: "Typical visit", value: report.visitMinutes === null ? "–" : minutes(report.visitMinutes), note: "Half of visits are shorter" }), "w3"),
    wide(card("Views a day", null, dailyChart(report.daily, CHANNELS, { noun: "Views", height: 270 })), "w7"),
    wide(card("Busiest times", null, weekGrid(report.week, "visits")), "w5"),
    wide(card("Most viewed screens", null, report.screens.length ? screensTable(report.screens) : el("p", "muted", "No single screen has been opened by 10 or more people yet."), ...[otherLine(report.otherScreens)].filter(Boolean)), "w7"),
    wide(card("By device", "Views", appBars(report.apps)), "w5"),
    wide(card(`By ${groupName("persona").toLowerCase()}`, "People", groupBars(report.persona, "persona")), "w6"),
    wide(card(`By ${groupName("location").toLowerCase()}`, "People", groupBars(report.location, "location")), "w6"),
  );
});
