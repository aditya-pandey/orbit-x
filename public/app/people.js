// People: one employee's profile, for the few people allowed to open one.
// Look someone up by employee ID, or pick from the recently active. The
// profile shows their work attributes, the apps and screens they use, each
// task they tried against everyone, and their signals as they arrive.
//
// The employee ID typed here goes to the server in a POST body, which turns
// it into the pseudonym it is stored under. It is remembered only in this
// browser tab (sessionStorage), so the page can show it back to you.

import { el, emptyState, fetchJson, formatDateTime, formatNumber, formatRelative } from "/app/console.js";
import { duration, minutes, readable } from "/app/ex.js";
import { blank, labelFor, useLabels } from "/app/filters.js";
import { card, rankedBars, tile } from "/app/charts.js";
import { dataTable } from "/app/table.js";

const $ = (id) => document.getElementById(id);
const content = $("content");
const LIVE_MS = 4000;
const typed = JSON.parse(sessionStorage.getItem("orbit.people.typed") ?? "{}");
const remember = (id, employeeId) => { typed[id] = employeeId; sessionStorage.setItem("orbit.people.typed", JSON.stringify(typed)); };
const shortId = (id) => `${id.slice(0, 10)}…`;
const nameOf = (id) => (typed[id] ? `Employee ${typed[id]}` : `Employee ${shortId(id)}`);
const wide = (node, size) => { node.classList.add(size); return node; };
const pct = (v) => (v === null || v === undefined ? null : `${Math.round(v)}%`);

const APPS = { "orbit-web": "orbit web", "orbit-mobile": "orbit phone", "orbit-kiosk": "Kiosk", "orbit-server": "orbit server", "neev-portal": "NEEV portal" };
const appName = (id) => APPS[id] ?? id ?? "Unknown app";
const ATTRS = [["persona", "Worker type", "persona"], ["locationId", "Location", "location"], ["shiftCode", "Shift", "shift"], ["grade", "Grade", null], ["language", "Language", "language"], ["joinedOn", "Joined", null]];

let picked = new URLSearchParams(location.search).get("id");
let timer = null;
let seen = new Set();

// ---------- Finding someone ----------

function finder(synthetic) {
  const form = el("form", "person-find");
  const label = el("label", "");
  label.append(el("span", "", "Employee ID"));
  const input = el("input");
  input.type = "search";
  input.autocomplete = "off";
  input.inputMode = "text";
  input.placeholder = synthetic ? "Try 500001" : "For example 104233";
  label.append(input);
  const go = el("button", "primary", "Open profile");
  go.type = "submit";
  const note = el("p", "form-message");
  note.setAttribute("role", "status");
  form.append(label, go, note);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const employeeId = input.value.trim();
    if (!employeeId) return;
    go.disabled = true;
    note.textContent = "";
    try {
      const response = await fetch("/api/ex/people/find", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
      remember(body.id, employeeId);
      input.value = "";
      open(body.id);
    } catch (error) {
      note.textContent = error.message;
    } finally {
      go.disabled = false;
    }
  });
  return form;
}

function recentList(people) {
  if (!people.length) return el("p", "quiet-note", "Nobody yet. Profiles appear as soon as someone signs in to a connected app.");
  const list = el("ul", "people-list");
  for (const p of people) {
    const li = el("li");
    const b = el("button", "person-row");
    b.type = "button";
    b.dataset.id = p.id;
    b.setAttribute("aria-pressed", String(p.id === picked));
    const who = el("span", "person-row-name", nameOf(p.id));
    who.append(el("small", "", [p.attributes.persona && labelFor("persona", p.attributes.persona), p.attributes.locationId && labelFor("location", p.attributes.locationId)].filter(Boolean).join(" · ") || "No work details yet"));
    b.append(who, el("span", "person-row-meta", `${formatNumber(p.tasks)} tasks · ${formatRelative(p.lastSeen)}`));
    b.addEventListener("click", () => open(p.id));
    li.append(b);
    list.append(li);
  }
  return list;
}

// ---------- One profile ----------

function header(p) {
  const box = el("section", "block person-head");
  const top = el("div", "person-title");
  const h = el("h2", "", nameOf(p.id));
  top.append(h, el("span", "pill tone-grey", "Restricted"));
  const id = el("p", "person-id");
  id.append("Stored as ", el("code", "", p.id));
  const chips = el("div", "person-chips");
  for (const [key, name, by] of ATTRS) {
    const value = p.attributes[key];
    if (value === undefined || value === null) continue;
    const chip = el("span", "person-chip");
    chip.append(el("small", "", name), el("strong", "", by ? labelFor(by, String(value)) : String(value)));
    chips.append(chip);
  }
  const facts = el("div", "dial-facts");
  const add = (name, value) => { const d = el("div"); d.append(el("span", "", name), el("strong", "", value)); facts.append(d); };
  add("First seen", p.firstSeen ? formatDateTime(p.firstSeen) : "–");
  add("Last seen", p.lastSeen ? formatRelative(p.lastSeen) : "–");
  add("Apps", p.apps.length ? p.apps.map(appName).join(", ") : "–");
  add("Signals", formatNumber(p.events));
  box.append(top, id, chips, facts);
  return box;
}

function taskTable(p) {
  const versus = (mine, all, format) => {
    if (mine === null || mine === undefined) return null;
    const span = el("span", "versus", format(mine));
    if (all !== null && all !== undefined) span.append(el("small", "", `everyone ${format(all)}`));
    return span;
  };
  return dataTable({
    caption: "Tasks this person tried", rows: p.tasks, sortBy: "attempts", descending: true,
    columns: [
      { key: "name", name: "Task", sort: (t) => t.name, cell: (t) => { const s = el("span", "", t.name); s.append(el("small", "", t.journey)); return s; } },
      { key: "attempts", name: "Attempts", num: true, high: true, sort: (t) => t.attempts, cell: (t) => formatNumber(t.attempts) },
      { key: "success", name: "Success rate", num: true, about: "Finished, and not sent back or rejected", sort: (t) => t.success, cell: (t) => versus(t.success, t.everyone?.success, pct) },
      { key: "minutes", name: "Avg. time", num: true, high: true, sort: (t) => t.minutes, cell: (t) => versus(t.minutes, t.everyone?.minutes, minutes) },
      { key: "steps", name: "Avg. steps", num: true, extra: true, sort: (t) => t.steps, cell: (t) => (t.steps === null ? null : String(Math.round(t.steps * 10) / 10)) },
      { key: "errors", name: "Errors", num: true, extra: true, sort: (t) => t.errors, cell: (t) => formatNumber(t.errors) },
      { key: "liked", name: "Said it went well", num: true, extra: true, sort: (t) => (t.answered ? t.liked / t.answered : null), cell: (t) => (t.answered ? `${t.liked} of ${t.answered}` : null) },
      { key: "last", name: "Last", sort: (t) => t.last, cell: (t) => formatRelative(t.last) },
    ],
  });
}

const STATE = { finished: ["Finished", "good"], stopped: ["Stopped", "poor"], open: ["Open", "none"], sent_back: ["Sent back", "mixed"], rejected: ["Rejected", "poor"] };
function recentRuns(p) {
  if (!p.recent.length) return el("p", "quiet-note", "No tasks yet.");
  const list = el("ol", "runs");
  for (const r of p.recent) {
    const li = el("li");
    const [text, key] = STATE[r.state] ?? [readable(r.state), "mixed"];
    const top = el("div", "runs-top");
    top.append(el("strong", "", r.name), el("span", `state state-${key}`, r.state === "stopped" && r.atStep ? `Stopped at ${readable(r.atStep)}` : text));
    const bits = [formatDateTime(r.at), appName(r.app)];
    if (r.minutes !== null) bits.push(minutes(r.minutes));
    if (r.steps !== null) bits.push(`${Math.round(r.steps)} taps`);
    if (r.errors) bits.push(`${r.errors} error${r.errors === 1 ? "" : "s"}${r.errorCode ? ` (${r.errorCode})` : ""}`);
    if (r.hours !== null) bits.push(`decided in ${duration(r.hours)}`);
    if (r.liked !== null) bits.push(r.liked ? "said it went well" : "said it didn't go well");
    li.append(top, el("span", "runs-meta", bits.join(" · ")));
    list.append(li);
  }
  return list;
}

// One line per signal: what it was, and the codes and numbers it carried.
const HIDE = new Set(["taskRunId", "eventId"]);
function signalLine(s, fresh) {
  const li = el("li", fresh ? "is-new" : "");
  const what = el("div", "signal-what");
  what.append(el("code", "", s.type), el("span", "signal-time", formatRelative(s.at)));
  const detail = Object.entries(s.payload ?? {}).filter(([k]) => !HIDE.has(k)).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
  li.append(what, el("span", "signal-detail", [appName(s.app), detail].filter(Boolean).join(" · ")));
  return li;
}
function signalList(p) {
  const list = el("ol", "signal-feed");
  list.setAttribute("aria-live", "polite");
  const first = seen.size === 0;
  for (const s of p.signals) { list.append(signalLine(s, !first && !seen.has(s.id))); seen.add(s.id); }
  if (!p.signals.length) list.append(el("li", "quiet-note", "No signals in the last 12 weeks."));
  return list;
}

function profileParts(p) {
  useLabels({ labels: p.labels });
  const tiles = [
    tile({ name: "Tasks tried", value: formatNumber(p.totals.attempts) }),
    tile({ name: "Finished", value: formatNumber(p.totals.finished) }),
    tile({ name: "Stopped part way", value: formatNumber(p.totals.stopped) }),
    tile({ name: "Errors seen", value: formatNumber(p.totals.errors) }),
  ].map((t) => wide(t, "w3"));
  const live = el("span", "live-dot", "Live");
  live.title = `Refreshes every ${LIVE_MS / 1000} seconds`;
  const uses = el("div");
  uses.append(p.screens.length ? rankedBars(p.screens.map((s) => ({ name: s.screen, value: s.views, text: formatNumber(s.views) }))) : el("p", "quiet-note", "No screens viewed yet."));
  const groups = el("div", "person-groups");
  const section = (title, items) => {
    const d = el("div");
    d.append(el("h3", "", title));
    const body = items.length ? el("div", "person-chips") : el("p", "quiet-note", "None");
    if (items.length) body.append(...items);
    d.append(body);
    return d;
  };
  groups.append(
    section("Audiences", p.cohorts.map((c) => el("span", "pill tone-indigo", c.name))),
    section("Journeys", p.loops.map((l) => el("span", "pill tone-blue", `${l.name}: ${l.status}`))),
    section("Personalization", p.nudges.shown ? [el("span", "pill tone-grey", `${p.nudges.shown} shown, ${p.nudges.clicked} clicked`)] : []),
  );
  return [
    header(p), ...tiles,
    card("Tasks, against everyone", "Last 12 weeks", taskTable(p)),
    wide(card("Recent attempts", null, recentRuns(p)), "w7"),
    wide(card("What they open most", "Screens viewed", uses, groups), "w5"),
    card("Signals as they arrive", live, signalList(p)),
  ];
}

// ---------- The page ----------

let session = null;
let people = [];

async function draw() {
  const box = el("div", "board person-board");
  const side = el("aside", "block w4 person-side");
  side.append(el("h2", "", "Find a person"), finder(session.workspace?.sandbox === "demo"), el("h3", "", "Recently active"), recentList(people));
  const main = el("div", "w8 person-main");
  box.append(side, main);
  content.className = "";
  content.replaceChildren(el("p", "person-notice", "Restricted. You can see this page because a platform admin gave you profile access. Every profile you open is written to the audit log."), box);
  if (picked) await show(main);
  else main.append(emptyState("users", "No profile open", "Type an employee ID, or pick someone from Recently active. Each profile you open is written to the audit log."));
}

async function show(main) {
  clearTimeout(timer);
  try {
    const p = await fetchJson(`/api/ex/people/${encodeURIComponent(picked)}`);
    const board = el("div", "board");
    board.append(...profileParts(p));
    main.replaceChildren(board);
    $("title").textContent = nameOf(p.id);
    // Keep it live while the tab is open: new signals appear within seconds.
    timer = setTimeout(function again() {
      if (document.visibilityState === "visible") show(main); else timer = setTimeout(again, LIVE_MS);
    }, LIVE_MS);
  } catch (error) {
    main.replaceChildren(el("p", "quiet-note", error.message));
  }
}

function open(id) {
  picked = id;
  seen = new Set();
  history.replaceState(null, "", `/app/people?id=${encodeURIComponent(id)}`);
  for (const b of document.querySelectorAll(".person-row")) b.setAttribute("aria-pressed", String(b.dataset.id === id));
  show(document.querySelector(".person-main"));
}

(async () => {
  session = await fetchJson("/api/session");
  if (!session.profileAccess) {
    return blank(content, "You can't open profiles", "orbit experience shows groups of at least 10 people. Opening one employee's profile needs profile access, which a platform admin gives in Data, Access.");
  }
  const method = await fetchJson("/api/ex/method").catch(() => null);
  if (method) useLabels(method);
  try {
    ({ people } = await fetchJson("/api/ex/people?limit=40"));
  } catch (error) {
    people = [];
  }
  await draw();
})();
