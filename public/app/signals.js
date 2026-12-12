// Signal check: what is arriving, what was refused, and the contracts. The
// server removes every identity before the data gets here (src/ex/guard.ts).

import { setActiveTab, setPageTabs } from "/app/shell.js";
import { askDays, drawFilters, queryOf, readFilters } from "/app/filters.js";
import { appColour, card, spark } from "/app/charts.js";
import {
  describeEvent,
  el,
  emptyState,
  fetchJson,
  formatDateTime,
  formatNumber,
  formatRelative,
  formatTime,
  icon,
  pill,
  pollForever,
  typeInfo,
} from "/app/console.js";

const VIEWS = ["stream", "quarantine"];

let currentView = "stream";
let traffic = "real";
let sourceFilter = "all";
let searchQuery = "";
let lastEvents = [];
let lastRejected = [];
let sourcesById = new Map();
const seenEventIds = new Set();

function showView(view) {
  currentView = VIEWS.includes(view) ? view : "stream";
  setActiveTab(currentView);
  document.getElementById("charts").hidden = currentView !== "stream";
  document.getElementById("filters").hidden = currentView !== "stream";
  for (const v of VIEWS) {
    const node = document.getElementById(`view-${v}`);
    if (node) node.hidden = v !== currentView;
  }
  history.replaceState(null, "", `/app/signals${location.search}${currentView === "stream" ? "" : `#${currentView}`}`);
}

setPageTabs([
  { id: "stream", label: "Arriving now", active: true },
  { id: "quarantine", label: "Refused" },
], (id) => showView(id));

function sourceLabel(sourceId) {
  if (!sourceId) return "legacy / unset";
  return sourcesById.get(sourceId)?.name ?? sourceId;
}

function renderSourceOptions(sources) {
  const select = document.getElementById("source-filter");
  if (!select) return;
  const current = select.value || sourceFilter;
  const opts = [el("option", "", "All connected apps")];
  opts[0].value = "all";
  for (const s of sources) {
    const opt = el("option", "", `${s.name} (${s.kind})`);
    opt.value = s.id;
    opts.push(opt);
  }
  select.replaceChildren(...opts);
  select.value = sources.some((s) => s.id === current) || current === "all" ? current : "all";
  sourceFilter = select.value;
}

function renderStream() {
  const tbody = document.getElementById("stream-body");
  const meta = document.getElementById("stream-meta");
  const q = searchQuery.trim().toLowerCase();

  const filtered = lastEvents.filter((e) => {
    if (sourceFilter !== "all" && e.sourceId !== sourceFilter) return false;
    if (!q) return true;
    const hay = [
      e.type,
      sourceLabel(e.sourceId),
      JSON.stringify(e.payload ?? {}),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });

  if (meta) {
    meta.textContent = `Showing ${filtered.length} of ${lastEvents.length} recent signals (${traffic} traffic${sourceFilter === "all" ? "" : ` · ${sourceLabel(sourceFilter)}`}).`;
  }

  if (!filtered.length) {
    const tr = el("tr");
    const td = el("td", "empty", lastEvents.length ? "No signals match the active filters." : "No signals yet. Connect an app to send the first one.");
    td.colSpan = 3;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = [];
  for (const e of filtered) {
    const isNew = seenEventIds.size > 0 && !seenEventIds.has(e.id);
    const tr = el("tr", isNew ? "is-new" : "");

    const timeTd = el("td", "nowrap");
    timeTd.append(formatRelative(e.ts));
    timeTd.title = formatTime(e.ts);

    // One line each; the payload opens underneath.
    const info = typeInfo(e.type);
    const sigTd = el("td");
    const details = el("details", "signal");
    const summary = el("summary");
    summary.append(pill(info.label, info.tone), el("span", "signal-text", describeEvent(e)));
    if (e.isTest) summary.append(pill("Test", "amber"));
    if (e.likelyDuplicate) summary.append(pill("Duplicate", "grey"));
    details.append(summary, el("pre", "", JSON.stringify({ type: e.type, sourceId: e.sourceId, payload: e.payload }, null, 2)));
    sigTd.append(details);

    const appTd = el("td", "nowrap");
    appTd.append(pill(sourceLabel(e.sourceId), e.sourceId ? "blue" : "grey"));

    tr.append(timeTd, sigTd, appTd);
    rows.push(tr);
  }
  for (const e of lastEvents) seenEventIds.add(e.id);
  tbody.replaceChildren(...rows);
}

function renderRejected() {
  const tbody = document.getElementById("rejected-body");
  const badge = document.getElementById("rejected-count");
  if (badge) badge.textContent = String(lastRejected.length);

  if (!lastRejected.length) {
    const tr = el("tr");
    const td = el("td", "empty", "Nothing refused.");
    td.colSpan = 3;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  tbody.replaceChildren(
    ...lastRejected.map((r) => {
      const tr = el("tr");
      const when = el("td", "nowrap", formatDateTime(r.receivedAt));
      const code = el("td", "nowrap");
      code.append(pill(r.reasonCode, "red"));
      const msg = el("td", "", r.reason);
      tr.append(when, code, msg);
      return tr;
    }),
  );
}

async function refresh() {
  const [eventsRes, rejectedRes, sourcesRes] = await Promise.all([
    fetchJson(`/api/events?limit=80&traffic=${encodeURIComponent(traffic)}`),
    fetchJson("/api/rejected?limit=50"),
    fetchJson("/api/sources"),
  ]);

  const sources = sourcesRes.sources ?? [];
  sourcesById = new Map(sources.map((s) => [s.id, s]));
  renderSourceOptions(sources);

  lastEvents = eventsRes.events ?? [];
  lastRejected = rejectedRes.rejected ?? [];

  renderStream();
  renderRejected();
}

const searchBox = document.querySelector(".input-with-icon span");
if (searchBox) searchBox.append(icon("search", "icon-sm"));

document.getElementById("source-filter")?.addEventListener("change", (e) => {
  sourceFilter = e.target.value;
  renderStream();
});

document.getElementById("traffic-filter")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-traffic]");
  if (!btn) return;
  traffic = btn.dataset.traffic;
  for (const b of document.querySelectorAll("#traffic-filter button")) {
    b.setAttribute("aria-pressed", String(b.dataset.traffic === traffic));
  }
  seenEventIds.clear();
  poller.trigger();
});

document.getElementById("stream-search")?.addEventListener("input", (e) => {
  searchQuery = e.target.value;
  renderStream();
});

const poller = pollForever(refresh, 4000);

document.getElementById("pause-btn")?.addEventListener("click", (e) => {
  const next = !poller.isPaused();
  poller.setPaused(next);
  e.target.textContent = next ? "Resume" : "Pause";
  // While live, the feed checks every 4 seconds; "Check now" only helps when paused.
  document.getElementById("refresh-btn").hidden = !next;
});

document.getElementById("refresh-btn")?.addEventListener("click", () => {
  poller.trigger();
});

// ---------- The shape of what arrives ----------

async function drawCharts(filters) {
  drawFilters(document.getElementById("filters"), filters, null, (next) => {
    history.replaceState(null, "", `/app/signals?${queryOf(next)}${location.hash}`);
    drawCharts(next);
  }, { custom: false });
  const report = await askDays("signals", filters).catch(() => null);
  const box = document.getElementById("charts");
  if (!report) return box.replaceChildren();
  // The numbers that used to be four tiles now sit in this card's heading.
  const note = `${formatNumber(report.total)} signals · ${formatNumber(Math.round(report.total / report.days))} a day · ${formatNumber(report.refused)} refused`;
  box.replaceChildren(report.total || report.apps.length ? appTable(report, note) : emptyState("activity", "No signals yet", "Connect an app in Settings, Connected apps. Its signals show here and in the feed as they arrive."));
}

// One row per connected app: is it sending, and since when has it been quiet?
// This replaced a "Signals a day" chart (12 Dec 2026). That chart had the same
// weekday shape as Usage, and it could not show which app had stopped.
const KIND = { web: "Web app", mobile: "Phone app", kiosk: "Kiosk", server: "Server", csv: "File import", file: "File import" };
function appTable(report, note) {
  const days = report.daily;
  const shortDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  const when = (i) => (i === days.length - 1 ? "today" : i === days.length - 2 ? "yesterday" : shortDay(days[i].day));
  const table = el("table", "data app-health");
  const head = el("tr");
  for (const [text, cls] of [["App", ""], [`${report.days} days`, ""], ["Signals", "num"], ["Status", "app-status"]]) head.append(el("th", cls, text));
  const thead = el("thead");
  thead.append(head);
  table.append(thead);
  const body = el("tbody");
  let quiet = 0;
  for (const app of report.apps) {
    const counts = days.map((d) => d[app.id] ?? 0);
    const last = counts.findLastIndex((n) => n > 0);
    const row = el("tr");
    const name = el("th");
    name.scope = "row";
    const dot = el("i", "app-dot");
    dot.style.background = appColour(app.id);
    const label = el("span", "app-name");
    label.append(dot, el("span", "", app.name));
    name.append(label, el("small", "", KIND[app.kind] ?? app.kind));
    const line = el("td");
    if (app.total) line.append(spark(counts, { width: 96, height: 28 }));
    else line.append(el("span", "none", "None"));
    if (last >= 0 && last < days.length - 2) quiet++;
    const status = last < 0 ? pill("Nothing yet", "grey") : last >= days.length - 2 ? pill("Sending", "green") : pill("Quiet", "amber");
    const statusCell = el("td", "app-status");
    statusCell.append(status, el("small", "", last < 0 ? "Never sent" : `Last ${when(last)}`));
    row.append(name, line, el("td", "num", formatNumber(app.total)), statusCell);
    body.append(row);
  }
  table.append(body);
  const wrap = el("div", "data-wrap");
  wrap.append(table);
  // What the signals are, in one line: the feed lists each one.
  const foot = el("div", "block-foot");
  const top = report.types.slice(0, 3).map((t) => `${typeInfo(t.type).label} ${formatNumber(t.n)}`).join(" · ");
  const more = report.types.length - 3;
  if (top) foot.append(el("p", "", `Most common: ${top}${more > 0 ? ` · ${more} more kind${more === 1 ? "" : "s"}` : ""}.`));
  const card_ = card(quiet ? `Each app · ${quiet} gone quiet` : "Each app", note, wrap);
  if (top) card_.append(foot);
  return card_;
}
drawCharts(readFilters());

// Contracts used to be copied here as a third tab. They live in one place
// now, Settings > Connected apps > Contracts, where they are also edited.
if (location.hash === "#schemas") location.replace("/app/connect#events");
showView(location.hash.replace(/^#/, ""));
window.addEventListener("hashchange", () => showView(location.hash.replace(/^#/, "")));
