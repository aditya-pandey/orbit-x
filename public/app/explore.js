// Explore: build your own table by dragging, the way a Freeform table works
// in Adobe Analysis Workspace.
//
//   - On the left, the components: dimensions (Who, What, When), metrics and
//     saved segments. Drag one onto the view, or click it.
//   - Rows: one dimension. Each row carries its own totals.
//   - Break down: open any single row by another dimension (the + beside it,
//     or drop a dimension on the row), or every row at once.
//   - A chart sits above the table and follows it.
//   - Grey italic numbers rest on few readings: a hint, not a result.
//   - Ready-made views to start from; save, link and download what you made.
//
// The whole view is kept in the address, so a link opens it again.

import { el, fetchJson, formatNumber, icon } from "/app/console.js";
import { duration, hint, minutes, readable, trend, whole } from "/app/ex.js";
import { blank, drawFilters, labelFor, linkTo, queryOf, useLabels, withFilters } from "/app/filters.js";
import { card, rankedBars, rings, shareRing } from "/app/charts.js";

const $ = (id) => document.getElementById(id);

// ---------- What can be dragged ----------

const DIMENSIONS = {
  persona: "Worker type", location: "Location", shift: "Shift", grade: "Grade", language: "Language", channel: "Device",
  journey: "Journey", task: "Task", result: "Result", step: "Step where stopped",
  week: "Week", weekday: "Day of week", hour: "Hour of day",
};
const DIMENSION_GROUPS = [["Who", ["persona", "location", "shift", "grade", "language", "channel"]], ["What", ["journey", "task", "result", "step"]], ["When", ["week", "weekday", "hour"]]];
const METRICS = {
  tasks: ["Tasks", "count"], people: ["People", "count"], score: ["Score", "score"], success: ["Success rate", "percent"], dropoff: ["Drop-off rate", "percent"],
  steps: ["Avg. steps", "steps"], minutes: ["Avg. time", "minutes"], turnaround: ["Turnaround", "hours"], errors: ["Error rate", "percent"], satisfaction: ["Satisfaction", "percent"],
};
const METRIC_GROUPS = [["Volume", ["tasks", "people"]], ["Experience", ["score", "success", "dropoff", "steps", "minutes", "turnaround", "errors", "satisfaction"]]];
// The names the EX-Next concept gave these.
const ACRONYM = { steps: "ACT", minutes: "ACTT" };
const ABOUT = {
  task: "What people were trying to do", journey: "The group of tasks a task belongs to", persona: "Shopfloor, office, manager and so on", location: "The plant or office",
  shift: "Shift A, B, C or general", grade: "Job grade", language: "The app's language", channel: "Web, phone or kiosk", week: "The week the task started",
  weekday: "Monday to Sunday", hour: "When the task started, local time", result: "Finished, stopped part way, or still open", step: "For tasks not finished: the last step reached",
  tasks: "Times someone started a task", people: "Different people", score: "Share of moments that flowed", success: "Finished, and not sent back or rejected",
  dropoff: "Stopped part way", minutes: "Active time to finish (ACTT: average time per task)", steps: "Taps to finish (ACT: average clicks per task)", turnaround: "Request to decision, 3 in 4 within this",
  errors: "Tasks where an error was shown", satisfaction: "Said yes when asked if it went smoothly",
};
// Lower is better for these.
const LOWER = new Set(["dropoff", "steps", "minutes", "turnaround", "errors"]);
const TIME = new Set(["week", "weekday", "hour"]);
const FILTER_BAR = ["location", "persona", "shift", "grade", "language", "channel"];
const WEEKDAY_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dimName = (key) => DIMENSIONS[key] ?? key;
const metricName = (key) => METRICS[key]?.[0] ?? key;

// Places to start from. Each opens like any other view, and can be changed.
const READY = [
  { name: "Which tasks are hardest", about: "Every task, lowest score first", view: { rows: "task", metrics: "score,success,steps,minutes,satisfaction", sort: "score:asc" } },
  { name: "Who finds work hardest", about: "Worker types, each broken down by task", view: { rows: "persona", split: "task", metrics: "score,success,satisfaction", sort: "score:asc" } },
  { name: "Where people give up", about: "The last step reached when a task was not finished", view: { rows: "step", metrics: "tasks,people" } },
  { name: "When work happens", about: "Tasks and success by hour of day", view: { rows: "hour", metrics: "tasks,success,minutes" } },
  { name: "Week by week", about: "The score and its main measures over time", view: { rows: "week", metrics: "score,success,steps,minutes" } },
  { name: "Phone, web or kiosk", about: "Each task, broken down by device", view: { rows: "task", split: "channel", metrics: "tasks,success,minutes" } },
];

// ---------- The view, kept in the address ----------

const params = new URLSearchParams(location.search);
const json = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const view = {
  rows: DIMENSIONS[params.get("rows")] ? params.get("rows") : "task",
  split: DIMENSIONS[params.get("split")] ? params.get("split") : null,
  // Single rows opened by a dimension: { rowValue: dimension }, or "" for a
  // row closed by hand while every row is broken down.
  open: json(params.get("open"), {}),
  metrics: (params.get("metrics") ?? "tasks,score,success,satisfaction").split(",").filter((m) => METRICS[m]),
  where: json(params.get("where"), []),
  segments: (params.get("segments") ?? "").split(",").filter(Boolean),
  chart: params.get("chart") === "off" ? "off" : "on",
  chartMetric: params.get("cm"),
  sort: params.get("sort") ?? "",
};
if (view.split === view.rows) view.split = null;
if (!view.metrics.length) view.metrics = ["tasks"];
const OWN = ["rows", "split", "open", "metrics", "where", "segments", "chart", "cm", "sort"];
function writeView() {
  const own = { rows: view.rows, metrics: view.metrics.join(",") };
  if (view.split) own.split = view.split;
  if (Object.keys(view.open).length) own.open = JSON.stringify(view.open);
  if (view.where.length) own.where = JSON.stringify(view.where.map(({ by, values }) => ({ by, values })));
  if (view.segments.length) own.segments = view.segments.join(",");
  if (view.chart === "off") own.chart = "off";
  if (view.chartMetric && view.metrics.includes(view.chartMetric)) own.cm = view.chartMetric;
  if (view.sort) own.sort = view.sort;
  return own;
}

let segments = [];
let saved = [];
let latest = null; // the last answer, for the filter value lists
let filters = null;
let redraw = () => {};

// How a value reads, for any dimension.
function valueName(by, value, names) {
  if (value === null || value === undefined || value === "") return "–";
  if (by === "task" || by === "journey") return names?.[by]?.[value] ?? value;
  if (FILTER_BAR.includes(by) && by !== "grade") return labelFor(by, value);
  if (by === "week") return `Week of ${new Date(`${value}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  if (by === "hour") { const h = Number(value); return `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`; }
  if (by === "weekday") return { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" }[value] ?? value;
  if (by === "result") return { finished: "Finished", stopped: "Stopped part way", open: "Still open" }[value] ?? value;
  if (by === "step") return readable(value).replace(/^./, (c) => c.toUpperCase());
  return value;
}
function format(unit, v) {
  if (v === null || v === undefined) return null;
  switch (unit) {
    case "count": return formatNumber(v);
    case "percent": return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}%`;
    case "minutes": return minutes(v);
    case "hours": return duration(v);
    case "steps": return (Math.round(v * 10) / 10).toFixed(1);
    default: return whole(v);
  }
}

// ---------- Small menus ----------

// A button that opens a panel under it. One open at a time; a click
// elsewhere or Escape closes it.
function menu(label, build, { className = "secondary sm", iconName = null, align = "left", ariaLabel = null } = {}) {
  const wrap = el("span", "menu");
  const button = el("button", className);
  button.type = "button";
  if (iconName) button.append(icon(iconName, "icon-sm"));
  if (label) button.append(el("span", "", label));
  if (ariaLabel) button.setAttribute("aria-label", ariaLabel);
  button.setAttribute("aria-haspopup", "true");
  button.setAttribute("aria-expanded", "false");
  const pop = el("div", `menu-pop${align === "right" ? " is-right" : ""}`);
  pop.hidden = true;
  const close = () => { pop.hidden = true; button.setAttribute("aria-expanded", "false"); };
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = pop.hidden;
    closeMenus();
    if (!opening) return;
    pop.replaceChildren(...build(close));
    pop.hidden = false;
    // Fixed to the window, so a scrolling table can't clip it.
    const r = button.getBoundingClientRect();
    const width = pop.offsetWidth;
    pop.style.top = `${Math.min(r.bottom + 6, window.innerHeight - Math.min(pop.offsetHeight, window.innerHeight - 16) - 8)}px`;
    pop.style.left = `${Math.max(8, Math.min(align === "right" ? r.right - width : r.left, window.innerWidth - width - 8))}px`;
    button.setAttribute("aria-expanded", "true");
    pop.querySelector("button, input")?.focus();
  });
  pop.addEventListener("click", (event) => event.stopPropagation());
  wrap.append(button, pop);
  return wrap;
}
function closeMenus() {
  for (const pop of document.querySelectorAll(".menu-pop:not([hidden])")) {
    pop.hidden = true;
    pop.previousElementSibling?.setAttribute("aria-expanded", "false");
  }
}
document.addEventListener("click", closeMenus);
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeMenus(); });
window.addEventListener("scroll", closeMenus, { passive: true });
window.addEventListener("resize", closeMenus);
function menuItem(name, about, onPick) {
  const b = el("button", "menu-item");
  b.type = "button";
  b.append(el("span", "", name));
  if (about) b.append(el("small", "", about));
  b.addEventListener("click", onPick);
  return b;
}

// ---------- Dragging ----------

// What is being dragged: { kind: "dimension" | "metric" | "segment", key, from }.
let dragging = null;
function draggable(node, item) {
  node.draggable = true;
  node.addEventListener("dragstart", (event) => {
    dragging = item;
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("text/plain", `${item.kind}:${item.key}`);
    document.body.classList.add("is-dragging");
  });
  node.addEventListener("dragend", () => { dragging = null; document.body.classList.remove("is-dragging"); });
}
// Something that takes a drop: accepts(item) says whether it may.
function droppable(node, accepts, onDrop) {
  node.addEventListener("dragover", (event) => {
    if (!dragging || !accepts(dragging)) return;
    event.preventDefault();
    node.classList.add("is-over");
  });
  node.addEventListener("dragleave", (event) => { if (!node.contains(event.relatedTarget)) node.classList.remove("is-over"); });
  node.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();
    node.classList.remove("is-over");
    if (dragging && accepts(dragging)) { onDrop(dragging); redraw(); }
  });
}

// Which zones take which pieces.
const TAKES = { rows: ["dimension"], split: ["dimension"], metrics: ["metric"], filter: ["dimension", "segment"] };

function place(item, zone) {
  if (!TAKES[zone].includes(item.kind)) return false;
  if (item.from && item.from !== zone) remove(item, item.from);
  if (zone === "rows") {
    if (view.split === item.key) view.split = view.rows === item.key ? null : view.rows;
    view.rows = item.key;
    view.open = {};
    view.sort = "";
  }
  if (zone === "split") { if (item.key === view.rows) return false; view.split = item.key; view.open = {}; }
  if (zone === "metrics" && !view.metrics.includes(item.key)) view.metrics = [...view.metrics, item.key].slice(0, 8);
  if (zone === "filter" && item.kind === "segment" && !view.segments.includes(item.key)) view.segments.push(item.key);
  if (zone === "filter" && item.kind === "dimension" && !view.where.some((w) => w.by === item.key)) view.where.push({ by: item.key, values: [], open: true });
  return true;
}
function remove(item, zone) {
  if (zone === "split") { view.split = null; view.open = {}; }
  if (zone === "metrics") view.metrics = view.metrics.filter((m) => m !== item.key);
  if (zone === "filter" && item.kind === "segment") view.segments = view.segments.filter((s) => s !== item.key);
  if (zone === "filter" && item.kind === "dimension") view.where = view.where.filter((w) => w.by !== item.key);
}

// A click (or Enter) on a piece does the likeliest thing: a metric becomes
// a column (or stops being one), a segment a filter, a dimension the rows.
function addByClick(item) {
  if (item.kind === "metric") { if (view.metrics.includes(item.key)) { if (view.metrics.length > 1) remove(item, "metrics"); } else place(item, "metrics"); }
  else if (item.kind === "segment") place(item, "filter");
  else if (item.key !== view.rows) place(item, "rows");
  redraw();
}

// ---------- Components ----------

function piece(item, name, used) {
  const b = el("button", `piece piece-${item.kind}${used ? " is-used" : ""}`);
  b.type = "button";
  b.append(el("span", "piece-mark"), el("span", "piece-name", name));
  if (ACRONYM[item.key]) b.append(el("span", "piece-tag", ACRONYM[item.key]));
  if (used) b.append(icon("check", "icon-sm piece-used"));
  b.setAttribute("aria-pressed", String(used));
  const verb = item.kind === "metric" ? (used ? "Remove the column" : "Add as a column") : item.kind === "segment" ? "Filter by it" : "Use as rows";
  b.setAttribute("aria-label", `${name}. ${verb}`);
  if (ABOUT[item.key]) hint(b, () => [name, ABOUT[item.key], `Click: ${verb.toLowerCase()}. Or drag it.`]);
  draggable(b, item);
  b.addEventListener("click", () => addByClick(item));
  return b;
}

function components() {
  const box = el("aside", "block explore-pieces");
  box.setAttribute("aria-label", "Components");
  const search = el("input");
  search.type = "search";
  search.placeholder = "Find a component";
  search.setAttribute("aria-label", "Find a dimension, metric or segment");
  const lists = el("div", "piece-groups");
  const group = (title, kind, items) => {
    const d = el("section", `piece-group piece-group-${kind}`);
    d.append(el("h3", "", title));
    const list = el("div", "piece-list");
    list.append(...items);
    d.append(list);
    return d;
  };
  const usedDim = (k) => k === view.rows || k === view.split || view.where.some((w) => w.by === k) || Object.values(view.open).includes(k);
  const segmentPieces = segments.map((s) => {
    const row = el("div", "piece-row");
    const del = el("button", "ghost sm piece-delete");
    del.type = "button";
    del.setAttribute("aria-label", `Delete the segment ${s.name}`);
    del.append(icon("x", "icon-sm"));
    del.addEventListener("click", async () => {
      if (!confirm(`Delete the segment “${s.name}”?`)) return;
      await fetch(`/api/ex/segments/${s.id}`, { method: "DELETE" });
      view.segments = view.segments.filter((id) => id !== s.id);
      await loadSegments();
      redraw();
    });
    row.append(piece({ kind: "segment", key: s.id }, s.name, view.segments.includes(s.id)), del);
    return row;
  });
  lists.append(
    el("p", "piece-kind", "Dimensions"),
    ...DIMENSION_GROUPS.map(([title, keys]) => group(title, "dimension", keys.map((k) => piece({ kind: "dimension", key: k }, dimName(k), usedDim(k))))),
    el("p", "piece-kind", "Metrics"),
    ...METRIC_GROUPS.map(([title, keys]) => group(title, "metric", keys.map((k) => piece({ kind: "metric", key: k }, metricName(k), view.metrics.includes(k))))),
    el("p", "piece-kind", "Segments"),
    group("Saved", "segment", segmentPieces.length ? segmentPieces : [el("p", "quiet-note", "Add a filter, then save it as a segment.")]),
  );
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    for (const p of lists.querySelectorAll(".piece")) p.closest(".piece-row, .piece").hidden = Boolean(q) && !p.textContent.toLowerCase().includes(q);
    for (const g of lists.querySelectorAll(".piece-group")) g.hidden = Boolean(q) && !g.querySelector(".piece:not([hidden]), .piece-row:not([hidden])");
  });
  box.append(el("h2", "", "Components"), search, lists);
  return box;
}

// ---------- The toolbar: start from, save, share, download ----------

function toolbar(answer, kids) {
  const bar = el("div", "explore-bar");
  const views = menu("Views", (close) => {
    const go = (query) => { close(); location.href = `/app/explore?${query}`; };
    const ready = READY.map((r) => menuItem(r.name, r.about, () => go(new URLSearchParams([...Object.entries(r.view), ...new URLSearchParams(queryOf(filters))]).toString())));
    const mine = saved.map((s) => {
      const row = el("div", "menu-row");
      const del = el("button", "ghost sm");
      del.type = "button";
      del.setAttribute("aria-label", `Delete the view ${s.name}`);
      del.append(icon("x", "icon-sm"));
      del.addEventListener("click", async () => {
        if (!confirm(`Delete the view “${s.name}”?`)) return;
        await fetch(`/api/ex/views/${s.id}`, { method: "DELETE" });
        await loadSaved();
        close();
      });
      row.append(menuItem(s.name, null, () => go(s.query)), del);
      return row;
    });
    return [el("p", "menu-title", "Ready-made"), ...ready, el("p", "menu-title", "Saved by your team"), ...(mine.length ? mine : [el("p", "quiet-note menu-empty", "None yet. Build a view, then Save view.")])];
  }, { iconName: "layers" });

  const save = menu("Save view", (close) => {
    const form = el("form", "menu-form");
    const name = el("input");
    name.type = "text";
    name.maxLength = 60;
    name.placeholder = "Name this view";
    name.setAttribute("aria-label", "View name");
    const go = el("button", "primary sm", "Save");
    go.type = "submit";
    const message = el("p", "quiet-note", "Keeps the rows, breakdowns, metrics, filters and dates. Everyone in this workspace can open it.");
    form.append(name, go, message);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!name.value.trim()) return name.focus();
      const response = await fetch("/api/ex/views", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.value.trim(), query: location.search.slice(1) }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { message.textContent = body.error?.message ?? "Couldn't save."; return; }
      await loadSaved();
      message.textContent = `Saved as “${body.view.name}”. Find it under Views.`;
      setTimeout(close, 1400);
    });
    return [form];
  }, { iconName: "plus", align: "right" });

  const link = el("button", "secondary sm");
  link.type = "button";
  link.append(icon("copy", "icon-sm"), el("span", "", "Copy link"));
  link.addEventListener("click", async () => {
    await navigator.clipboard?.writeText(location.href).catch(() => {});
    link.lastChild.textContent = "Link copied";
    setTimeout(() => { link.lastChild.textContent = "Copy link"; }, 1800);
  });

  const download = el("button", "secondary sm");
  download.type = "button";
  download.append(icon("download", "icon-sm"), el("span", "", "Download CSV"));
  download.disabled = !answer || answer.hidden || !answer.rows?.length;
  download.addEventListener("click", () => saveCsv(answer, kids));

  bar.append(views, save, link, download);
  return bar;
}

// ---------- The zones ----------

function zone(id, title, hintText, chips) {
  const box = el("div", `zone zone-${id}`);
  box.dataset.zone = id;
  const head = el("div", "zone-head");
  head.append(el("span", "zone-title", title), el("span", "zone-hint", hintText));
  const body = el("div", "zone-body");
  if (chips.length) body.append(...chips); else body.append(el("span", "zone-empty", "Drop here"));
  box.append(head, body);
  droppable(box, (item) => TAKES[id].includes(item.kind), (item) => place(item, id));
  return box;
}

function chip(item, zoneId, name, { removable = true, extra = null } = {}) {
  const c = el("span", `chip chip-${item.kind}`);
  draggable(c, { ...item, from: zoneId });
  c.append(el("span", "", name));
  if (extra) c.append(extra);
  if (removable) {
    const x = el("button", "chip-x");
    x.type = "button";
    x.setAttribute("aria-label", `Remove ${name}`);
    x.append(icon("x", "icon-sm"));
    x.addEventListener("click", () => { remove(item, zoneId); redraw(); });
    c.append(x);
  }
  return c;
}

// A filter on one dimension: pick its values.
function filterChip(rule) {
  const values = latest?.values?.[rule.by] ?? [];
  const summary = rule.values.length === 0 ? "pick values" : rule.values.length === 1 ? valueName(rule.by, rule.values[0], latest?.names) : `${rule.values.length} chosen`;
  const toggle = el("button", "chip-pick", summary);
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(Boolean(rule.open)));
  const pop = el("div", "chip-pop");
  pop.hidden = !rule.open;
  pop.setAttribute("role", "group");
  pop.setAttribute("aria-label", `${dimName(rule.by)}: values to keep`);
  if (!values.length) pop.append(el("p", "quiet-note", "No value has 10 or more people."));
  for (const v of values) {
    const label = el("label", "check");
    const box = el("input");
    box.type = "checkbox";
    box.checked = rule.values.includes(v);
    box.addEventListener("change", () => { rule.values = box.checked ? [...rule.values, v] : rule.values.filter((x) => x !== v); });
    label.append(box, valueName(rule.by, v, latest?.names));
    pop.append(label);
  }
  const done = el("button", "primary sm", "Apply");
  done.type = "button";
  done.addEventListener("click", () => { rule.open = false; redraw(); });
  pop.append(done);
  pop.addEventListener("click", (event) => event.stopPropagation());
  toggle.addEventListener("click", (event) => { event.stopPropagation(); rule.open = !rule.open; pop.hidden = !rule.open; toggle.setAttribute("aria-expanded", String(rule.open)); });
  const wrap = el("span", "chip-filter");
  wrap.append(toggle, pop);
  return chip({ kind: "dimension", key: rule.by }, "filter", `${dimName(rule.by)}:`, { extra: wrap });
}

function zones() {
  const box = el("section", "block explore-zones");
  const segmentChips = view.segments.map((id) => chip({ kind: "segment", key: id }, "filter", segments.find((s) => s.id === id)?.name ?? "Deleted segment"));
  const filterBox = zone("filter", "Filter", "Keeps some tasks", [...view.where.map(filterChip), ...segmentChips]);
  const ready = view.where.filter((w) => w.values.length);
  if (ready.length) {
    const save = el("form", "save-segment");
    const name = el("input");
    name.type = "text";
    name.placeholder = "Name this filter";
    name.maxLength = 60;
    name.setAttribute("aria-label", "Segment name");
    const go = el("button", "secondary sm", "Save as segment");
    go.type = "submit";
    save.append(name, go);
    save.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!name.value.trim()) return name.focus();
      const response = await fetch("/api/ex/segments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.value.trim(), rules: ready.map(({ by, values }) => ({ by, values })) }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { name.setCustomValidity(body.error?.message ?? "Couldn't save"); name.reportValidity(); return; }
      view.where = view.where.filter((w) => !w.values.length);
      view.segments.push(body.segment.id);
      await loadSegments();
      redraw();
    });
    filterBox.append(save);
  }
  box.append(
    zone("rows", "Rows", "One dimension", [chip({ kind: "dimension", key: view.rows }, "rows", dimName(view.rows), { removable: false })]),
    zone("metrics", "Metrics", "Columns", view.metrics.map((m) => chip({ kind: "metric", key: m }, "metrics", metricName(m), { removable: view.metrics.length > 1 }))),
    zone("split", "Breakdown", "Splits every row", view.split ? [chip({ kind: "dimension", key: view.split }, "split", dimName(view.split))] : []),
    filterBox,
  );
  return box;
}

// ---------- Order ----------

function naturalKey(by, value, names) {
  if (by === "weekday") return WEEKDAY_ORDER.indexOf(value);
  if (by === "hour") return Number(value);
  if (by === "week") return value;
  return valueName(by, value, names).toLowerCase();
}
function sortOf(metrics) {
  const [key, dir] = view.sort.split(":");
  if (key === "name") return { key: "name", desc: dir === "desc" };
  if (metrics.some((m) => m.key === key)) return { key, desc: dir !== "asc" };
  if (TIME.has(view.rows)) return { key: "name", desc: false };
  return { key: metrics[0].key, desc: true };
}
function ordered(rows, by, sort, names) {
  return [...rows].sort((a, b) => {
    if (sort.key === "name") {
      const x = naturalKey(by, a.key, names), y = naturalKey(by, b.key, names);
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1);
    }
    const x = a.hidden ? null : a.values[sort.key], y = b.hidden ? null : b.values[sort.key];
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x - y) * (sort.desc ? -1 : 1);
  });
}

// ---------- The table ----------

// Which dimension a row is broken down by: its own, or every row's.
const openBy = (key) => (key in view.open ? view.open[key] || null : view.split);

// One number: its text, a bar, a share of the row above for counts, and
// grey italics when it rests on few readings.
function valueCell(m, row, { scale, whole: of, first }) {
  const td = el("td", "num ex-cell");
  if (row.hidden) {
    if (first) {
      const s = el("span", "none", "Under 10 people");
      hint(s, () => ["Hidden for privacy", "Fewer than 10 people, or hidden with a smaller group so it can't be worked out from the total."]);
      td.append(s);
    }
    return td;
  }
  const v = row.values[m.key];
  if (v === null || v === undefined) {
    const s = el("span", "none", "–");
    hint(s, () => [m.name, `Fewer than ${latest?.method?.hintFrom ?? 5} readings`]);
    td.append(s);
    return td;
  }
  const thin = row.thin?.includes(m.key);
  const inner = el("div", `ex-value${thin ? " is-thin" : ""}`);
  const top = el("span", "ex-top");
  top.append(el("span", "ex-text", format(m.unit, v)));
  if (m.unit === "count" && of) top.append(el("small", "ex-share", `${Math.round((100 * v) / Math.max(1, of))}%`));
  const track = el("span", "ex-track");
  const bar = el("i");
  const share = m.unit === "percent" || m.unit === "score" ? v / 100 : v / Math.max(1e-9, scale[m.key] || v);
  bar.style.width = `${Math.max(1, Math.min(100, 100 * share))}%`;
  track.append(bar);
  inner.append(top, track);
  if (thin) hint(inner, () => [`${m.name}: ${format(m.unit, v)}`, `From fewer than ${latest?.method?.nMin ?? 30} readings: a hint, not a result.`]);
  td.append(inner);
  return td;
}

// The + beside a row: break just this row down.
function breakMenu(row, names) {
  const label = valueName(view.rows, row.key, names);
  return menu("", (close) => [
    el("p", "menu-title", `Break down ${label} by`),
    ...Object.keys(DIMENSIONS).filter((k) => k !== view.rows).map((k) => menuItem(dimName(k), null, () => { close(); view.open = { ...view.open, [row.key]: k }; redraw(); })),
  ], { className: "ex-expand", iconName: "plus", ariaLabel: `Break down ${label} by another dimension` });
}

function table(answer, kids) {
  const metrics = answer.metrics;
  const sort = sortOf(metrics);
  const names = answer.names;
  const top = ordered(answer.rows, view.rows, sort, names);
  // Bars are scaled to the largest value among the rows.
  const scale = Object.fromEntries(metrics.map((m) => [m.key, Math.max(0, ...top.filter((r) => !r.hidden).map((r) => r.values[m.key] ?? 0))]));

  const wrap = el("div", "data-wrap");
  const t = el("table", "data explore-table");
  const head = el("tr");
  const header = (key, name, about) => {
    const th = el("th", key === "name" ? "" : "num");
    th.scope = "col";
    const b = el("button", "th-sort");
    b.type = "button";
    b.append(el("span", "", name));
    if (ACRONYM[key]) b.append(el("span", "piece-tag", ACRONYM[key]));
    const on = sort.key === key;
    b.append(el("span", "th-arrow", on ? (sort.desc ? "↓" : "↑") : ""));
    th.setAttribute("aria-sort", on ? (sort.desc ? "descending" : "ascending") : "none");
    b.addEventListener("click", () => {
      const desc = on ? !sort.desc : key !== "name";
      view.sort = `${key}:${desc ? "desc" : "asc"}`;
      redraw();
    });
    if (about) hint(b, () => [name, about, "Click to sort"]);
    th.append(b);
    // Drop a metric on a column to put it there.
    if (key !== "name") droppable(th, (item) => item.kind === "metric" && item.key !== key, (item) => {
      const rest = view.metrics.filter((m) => m !== item.key);
      rest.splice(rest.indexOf(key), 0, item.key);
      view.metrics = rest.slice(0, 8);
    });
    return th;
  };
  head.append(header("name", dimName(view.rows)), ...metrics.map((m) => header(m.key, m.name, m.about)));
  const thead = el("thead");
  thead.append(head);

  const body = el("tbody");
  const line = (row, { level, parent = null, by }) => {
    const tr = el("tr", level === 0 ? "ex-row" : level === 1 ? "ex-child" : "is-total");
    const th = el("th", "ex-name");
    th.scope = "row";
    const name = el("span", "ex-label", level < 0 ? "All" : valueName(by, row.key, names));
    th.append(name);
    if (level === 0 && !row.hidden) {
      const dim = openBy(row.key);
      const tools = el("span", "ex-tools");
      if (dim) {
        const tag = el("button", "ex-by");
        tag.type = "button";
        tag.append(el("span", "", `by ${dimName(dim).toLowerCase()}`), icon("x", "icon-sm"));
        tag.setAttribute("aria-label", `Close the breakdown by ${dimName(dim).toLowerCase()}`);
        tag.addEventListener("click", () => {
          const next = { ...view.open };
          if (view.split) next[row.key] = ""; else delete next[row.key];
          view.open = next;
          redraw();
        });
        tools.append(tag);
      } else tools.append(breakMenu(row, names));
      th.append(tools);
      // Drop a dimension on a row to break it down.
      droppable(tr, (item) => item.kind === "dimension" && item.key !== view.rows, (item) => { view.open = { ...view.open, [row.key]: item.key }; });
    }
    const of = (m) => (level === 0 ? answer.total.values[m.key] : level === 1 ? parent.values[m.key] : null);
    tr.append(th, ...metrics.map((m, i) => valueCell(m, row, { scale, whole: of(m), first: i === 0 })));
    return tr;
  };
  body.append(line(answer.total, { level: -1, by: view.rows }));
  for (const row of top) {
    body.append(line(row, { level: 0, by: view.rows }));
    const dim = openBy(row.key);
    const children = dim && !row.hidden ? kids[dim]?.get(row.key) : null;
    if (!children) continue;
    if (!children.length) {
      const tr = el("tr", "ex-child");
      const td = el("td", "none ex-empty", `No ${dimName(dim).toLowerCase()} with enough people to show.`);
      td.colSpan = metrics.length + 1;
      tr.append(td);
      body.append(tr);
      continue;
    }
    const childSort = sort.key === "name" || TIME.has(dim) ? { key: "name", desc: false } : sort;
    for (const c of ordered(children, dim, childSort, names)) body.append(line(c, { level: 1, parent: row, by: dim }));
  }
  t.append(thead, body);
  wrap.append(t);
  return wrap;
}

// ---------- The chart above the table ----------

// Each kind of number gets the chart that reads at a glance:
// a score or a percentage has a top, so each row is a ring filled to it;
// tasks add up to a whole, so they share one ring; people can be in more
// than one row, so each row is a ring of the share of everyone; times and
// steps have no top, so they stay bars. Weeks are always a line.
const chosen = (metrics) => metrics.find((x) => x.key === view.chartMetric) ?? metrics[0];

function chart(answer) {
  const metrics = answer.metrics;
  const m = chosen(metrics);
  const visible = answer.rows.filter((r) => !r.hidden && r.values[m.key] !== null);
  if (view.rows === "week") {
    const points = [...answer.rows].sort((a, b) => (a.key < b.key ? -1 : 1)).map((r) => ({ end: `${r.key}T00:00:00Z`, value: r.hidden ? null : r.values[m.key] }));
    return trend(points, { name: m.name, height: 230, format: (v) => format(m.unit, v) ?? "–", length: { days: 7 } });
  }
  const nameOf = (r) => valueName(view.rows, r.key, answer.names);
  const tip = (r) => [nameOf(r), ...metrics.map((x) => `${x.name}: ${format(x.unit, r.values[x.key]) ?? "not enough data"}${r.thin.includes(x.key) ? " (few readings)" : ""}`)];
  const box = el("div", "ex-chart");
  if (m.key === "tasks") {
    const list = ordered(visible, view.rows, { key: m.key, desc: true }, answer.names);
    if (!list.length) return el("p", "quiet-note", "Nothing to chart yet.");
    box.append(shareRing(list.map((r) => ({ name: nameOf(r), value: r.values[m.key], tip: tip(r) })), { total: answer.total.values[m.key], noun: "tasks" }));
    return box;
  }
  const sort = sortOf(metrics);
  const list = ordered(visible, view.rows, sort.key === "name" || sort.key === m.key ? sort : { key: m.key, desc: true }, answer.names).slice(0, 12);
  if (!list.length) return el("p", "quiet-note", "Nothing to chart yet.");
  if (m.unit === "score" || m.unit === "percent") {
    box.append(rings(list.map((r) => ({
      name: nameOf(r), value: r.values[m.key], text: format(m.unit, r.values[m.key]), tip: tip(r),
      poor: m.unit === "score" && r.values[m.key] < 50,
    }))));
  } else if (m.key === "people" && answer.total.values.people) {
    const all = answer.total.values.people;
    box.append(rings(list.map((r) => ({
      name: nameOf(r), value: (100 * r.values.people) / all, text: `${Math.round((100 * r.values.people) / all)}%`,
      sub: `${formatNumber(r.values.people)} people`, tip: tip(r),
    }))));
    box.append(el("p", "quiet-note", `Each ring is the share of all ${formatNumber(all)} people. One person can be in more than one.`));
  } else {
    box.append(rankedBars(list.map((r) => ({ name: nameOf(r), value: r.values[m.key], text: format(m.unit, r.values[m.key]), tip: tip(r) }))));
  }
  if (visible.length > 12) box.append(el("p", "quiet-note", `The first 12 of ${visible.length} rows, in the table's order.`));
  return box;
}

// The metric to chart, as a segmented control; and a button to hide the chart.
function chartControls(answer) {
  const box = el("div", "ex-chart-controls");
  if (view.chart !== "off" && answer.metrics.length > 1) {
    const pick = el("div", "segmented ex-chart-pick");
    pick.setAttribute("role", "group");
    pick.setAttribute("aria-label", "Metric to chart");
    const now = chosen(answer.metrics);
    for (const m of answer.metrics) {
      const b = el("button", "", m.name);
      b.type = "button";
      b.setAttribute("aria-pressed", String(m === now));
      b.addEventListener("click", () => { view.chartMetric = m.key; redraw(); });
      pick.append(b);
    }
    box.append(pick);
  }
  const toggle = el("button", "ghost sm", view.chart === "off" ? "Show chart" : "Hide chart");
  toggle.type = "button";
  toggle.addEventListener("click", () => { view.chart = view.chart === "off" ? "on" : "off"; redraw(); });
  box.append(toggle);
  return box;
}

function result(answer, kids) {
  const metrics = answer.metrics;
  if (!answer.rows.length) return card("Result", null, el("p", "quiet-note", "Nothing matches. Remove a filter or choose longer dates."));
  const hidden = answer.rows.filter((r) => r.hidden).length;
  const allKids = Object.values(kids).flatMap((map) => [...map.values()].flat());
  const anyThin = [...answer.rows, ...allKids].some((r) => r.thin?.length);
  const title = `${metrics.map((m) => m.name).join(", ")} by ${dimName(view.rows).toLowerCase()}`;
  const parts = [];
  if (view.chart !== "off") parts.push(chart(answer));
  parts.push(table(answer, kids));
  const notes = [`${formatNumber(answer.tasks)} tasks by ${formatNumber(answer.people)} people.`];
  if (anyThin) notes.push(`Grey italic numbers rest on fewer than ${answer.method.nMin} readings: a hint, not a result.`);
  if (hidden || allKids.some((r) => r.hidden)) notes.push("Some rows are hidden to protect small groups.");
  if (metrics.some((m) => m.unit === "count")) notes.push("The percentage beside a count is its share of the row above.");
  return card(title, chartControls(answer), ...parts, el("p", "quiet-note explore-note", notes.join(" ")));
}

// ---------- Download ----------

function saveCsv(answer, kids) {
  if (!answer || answer.hidden) return;
  const metrics = answer.metrics;
  const cell = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const num = (m, r) => (r.hidden || r.values[m.key] === null ? "" : Math.round(r.values[m.key] * 10) / 10);
  const note = (r) => (r.hidden ? "hidden: fewer than 10 people" : r.thin?.length ? `few readings: ${r.thin.map(metricName).join(", ")}` : "");
  const lines = [[dimName(view.rows), "Broken down by", "Value", ...metrics.map((m) => m.name), "Note"]];
  lines.push(["All", "", "", ...metrics.map((m) => num(m, answer.total)), note(answer.total)]);
  for (const r of ordered(answer.rows, view.rows, sortOf(metrics), answer.names)) {
    const name = valueName(view.rows, r.key, answer.names);
    lines.push([name, "", "", ...metrics.map((m) => num(m, r)), note(r)]);
    const dim = openBy(r.key);
    for (const c of (dim && !r.hidden && kids[dim]?.get(r.key)) || []) lines.push([name, dimName(dim), valueName(dim, c.key, answer.names), ...metrics.map((m) => num(m, c)), note(c)]);
  }
  const blob = new Blob([lines.map((l) => l.map(cell).join(",")).join("\n")], { type: "text/csv" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = `orbit-explore-${view.rows}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- Running the page ----------

async function loadSegments() {
  ({ segments } = await fetchJson("/api/ex/segments").catch(() => ({ segments: [] })));
}
async function loadSaved() {
  ({ views: saved } = await fetchJson("/api/ex/views").catch(() => ({ views: [] })));
}

function query(split) {
  const rules = [
    ...view.where.filter((w) => w.values.length).map(({ by, values }) => ({ by, values })),
    ...view.segments.flatMap((id) => segments.find((s) => s.id === id)?.rules ?? []),
  ];
  const q = new URLSearchParams({ rows: view.rows, metrics: view.metrics.join(",") });
  if (split) q.set("split", split);
  if (rules.length) q.set("where", JSON.stringify(rules));
  return q;
}

await Promise.all([loadSegments(), loadSaved()]);
withFilters(async (f, go, current) => {
  filters = f;
  const content = $("content");
  // One answer per breakdown in use: every row's, and each opened row's.
  for (const [k, d] of Object.entries(view.open)) if (d === view.rows || (d && !DIMENSIONS[d])) delete view.open[k];
  const dims = [...new Set([view.split, ...Object.values(view.open)].filter(Boolean))];
  const answers = await Promise.all((dims.length ? dims : [null]).map((d) => fetchJson(`/api/ex/explore?${query(d)}&${queryOf(f)}`)));
  if (!current()) return;
  const answer = answers[0];
  const kids = Object.fromEntries(dims.map((d, i) => [d, new Map((answers[i].rows ?? []).map((r) => [r.key, r.children ?? []]))]));
  latest = answer;
  useLabels(answer.method);
  drawFilters($("filters"), f, null, go);
  history.replaceState(null, "", linkTo(location.pathname, f, writeView()));
  redraw = () => go(filters);
  const layout = el("div", "explore");
  const main = el("div", "explore-main");
  // Views, Save, Copy link and Download sit in the title row, like the
  // buttons on every other page; the zones and the result get the height.
  $("actions").replaceChildren(toolbar(answer, kids));
  main.append(zones(), answer.hidden ? hiddenNote(answer) : result(answer, kids));
  layout.append(components(), main);
  content.className = "";
  content.replaceChildren(layout);
}, OWN);

function hiddenNote(answer) {
  const box = el("div");
  blank(box, "This filter describes too few people", `To protect privacy, a view needs at least ${answer.method.kMin} people, and can't leave out fewer than ${answer.method.kMin}. Remove a filter or choose longer dates.`);
  return box;
}
