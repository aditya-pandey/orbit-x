// The filter bar: dates, then any mix of location, worker type, shift,
// language and device. Choices are kept in the address, so a view can be sent
// to someone, and they follow you from page to page (see shell.js).

import { el, emptyState, fetchJson } from "/app/console.js";

export const PERIODS = [[7, "Last 7 days"], [28, "Last 28 days"], [84, "Last 12 weeks"]];
// Every way to break results down. Grade is offered as a breakdown only.
const GROUPS = { location: "Location", persona: "Worker type", shift: "Shift", language: "Language", channel: "Device", grade: "Grade" };
const IN_BAR = ["location", "persona", "shift", "language", "channel"];
export const groupName = (by) => GROUPS[by];

let labels = {};
export const useLabels = (method) => { labels = method.labels ?? {}; };
export const labelFor = (by, value) => labels[by]?.[value] ?? (by === "shift" ? (value === "G" ? "General shift" : `Shift ${value}`) : value);

// ---------- Reading and writing the address ----------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
// { days, from, to, only }. from and to are set only for custom dates.
export function readFilters(search = location.search) {
  const q = new URLSearchParams(search);
  const days = PERIODS.some(([d]) => d === Number(q.get("days"))) ? Number(q.get("days")) : 28;
  const custom = DATE.test(q.get("from") ?? "") && DATE.test(q.get("to") ?? "");
  const only = {};
  for (const by of Object.keys(GROUPS)) if (q.get(by)) only[by] = q.get(by);
  return { days, from: custom ? q.get("from") : null, to: custom ? q.get("to") : null, only };
}
export function queryOf({ days, from, to, only }) {
  const q = new URLSearchParams(from ? { from, to } : { days });
  for (const [by, value] of Object.entries(only)) q.set(by, value);
  return q.toString();
}
// An address with the filters on it, and whatever else the page needs.
export const linkTo = (path, filters, more = {}) => `${path}?${new URLSearchParams([...Object.entries(more), ...new URLSearchParams(queryOf(filters))])}`;

const DAY = 86_400_000;
const iso = (at) => new Date(at).toISOString().slice(0, 10);
const shortDate = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const lengthOf = ({ days, from, to }) => (from ? Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1 : days);
export const periodName = (f) => (f.from ? `${shortDate(f.from)} to ${shortDate(f.to)}` : PERIODS.find(([d]) => d === f.days)[1]);
export const beforeName = (f) => `previous ${lengthOf(f)} days`;

// ---------- Drawing the bar ----------

function field(name, control, on) {
  const label = el("label", `filter${on ? " is-on" : ""}`);
  label.append(el("span", "", name), control);
  return label;
}

// Dates: the set periods, the custom range in use (if any), and "Choose
// dates…", which opens a small panel under the filter, the way Adobe's date
// range picker does. The bar itself never grows a second row.
function dateFields(filters, onChange, custom) {
  const select = el("select");
  for (const [days, name] of PERIODS) select.append(new Option(name, String(days)));
  if (custom && filters.from) select.append(new Option(periodName(filters), "custom"));
  if (custom) select.append(new Option("Choose dates…", "pick"));
  const now = custom && filters.from ? "custom" : String(filters.days);
  select.value = now;
  const label = field("Dates", select, false);
  if (!custom) {
    select.addEventListener("change", () => onChange({ ...filters, days: Number(select.value), from: null, to: null }));
    return [label];
  }
  const today = iso(Date.now());
  const panel = el("form", "filter-dates");
  panel.hidden = true;
  panel.setAttribute("aria-label", "Choose dates");
  const date = (name, value) => {
    const box = el("label", "filter-date");
    const input = el("input");
    input.type = "date";
    input.required = true;
    input.max = today;
    input.min = iso(Date.now() - 84 * DAY);
    input.value = value;
    box.append(el("span", "", name), input);
    return [box, input];
  };
  const [fromBox, from] = date("From", filters.from ?? iso(Date.now() - 27 * DAY));
  const [toBox, to] = date("To", filters.to ?? today);
  const apply = el("button", "primary sm", "Apply");
  const cancel = el("button", "secondary sm", "Cancel");
  cancel.type = "button";
  const problem = el("p", "filter-problem");
  problem.setAttribute("role", "alert");
  const buttons = el("div", "filter-dates-buttons");
  buttons.append(el("span", "filter-dates-hint", "7 to 84 days"), cancel, apply);
  panel.append(fromBox, toBox, problem, buttons);
  const close = () => {
    panel.hidden = true;
    problem.textContent = "";
    select.value = now;
    select.focus();
  };
  cancel.addEventListener("click", close);
  panel.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); close(); } });
  panel.addEventListener("submit", (event) => {
    event.preventDefault();
    const length = lengthOf({ from: from.value, to: to.value });
    problem.textContent = length < 7 ? "Choose at least 7 days." : length > 84 ? "Choose at most 84 days." : "";
    if (!problem.textContent) onChange({ ...filters, from: from.value, to: to.value });
  });
  select.addEventListener("change", () => {
    if (select.value === "pick") {
      panel.hidden = false;
      requestAnimationFrame(() => panel.querySelector("button.ox-select, input")?.focus());
      return;
    }
    panel.hidden = true;
    if (select.value !== "custom") onChange({ ...filters, days: Number(select.value), from: null, to: null });
  });
  const wrap = el("div", "filter-date-wrap");
  wrap.append(label, panel);
  return [wrap];
}

let open = false; // the bar on a phone, kept open while choosing
// choices: what the server says can be picked, or null on pages that only take
// dates. custom: whether the page can use dates other than the set periods.
export function drawFilters(box, filters, choices, onChange, { custom = true } = {}) {
  box.className = "filters";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Filters");
  const focused = document.activeElement?.closest?.(".filter")?.querySelector("span").textContent;
  const change = (next) => onChange(next);
  const parts = dateFields(filters, change, custom);
  if (choices) {
    const more = el("div", "filter-more");
    more.id = "filter-more";
    for (const by of IN_BAR) {
      const values = choices.find((c) => c.by === by)?.values ?? [];
      const chosen = filters.only[by];
      if (values.length < 2 && !chosen) continue;
      const select = el("select");
      select.append(new Option("All", ""), ...[...new Set([...values, ...(chosen ? [chosen] : [])])].map((v) => new Option(labelFor(by, v), v)).sort((a, b) => a.text.localeCompare(b.text)));
      select.value = chosen ?? "";
      select.addEventListener("change", () => {
        const { [by]: _gone, ...rest } = filters.only;
        change({ ...filters, only: select.value ? { ...rest, [by]: select.value } : rest });
      });
      more.append(field(GROUPS[by], select, Boolean(chosen)));
    }
    const count = Object.keys(filters.only).length;
    if (count) {
      const clear = el("button", "ghost sm", count === 1 ? "Clear filter" : `Clear ${count} filters`);
      clear.type = "button";
      clear.addEventListener("click", () => change({ ...filters, only: {} }));
      more.append(clear);
    }
    const toggle = el("button", "secondary sm filter-toggle", count ? `Filters (${count})` : "Filters");
    toggle.type = "button";
    toggle.setAttribute("aria-controls", more.id);
    const show = () => { toggle.setAttribute("aria-expanded", String(open)); more.classList.toggle("is-open", open); };
    toggle.addEventListener("click", () => { open = !open; show(); });
    show();
    parts.push(toggle, more);
  }
  box.replaceChildren(...parts);
  // Keep the keyboard where it was after the page redraws.
  if (focused) [...box.querySelectorAll(".filter")].find((f) => f.querySelector("span").textContent === focused)?.querySelector("select").focus();
}

// Who the page is about, in words: "Shopfloor, Shift B".
export const whoName = (filters) => Object.entries(filters.only).map(([by, value]) => labelFor(by, value)).join(", ");

// ---------- Running a page ----------

// Runs draw now, and again whenever a filter changes. keep: address
// parameters that belong to the page itself, such as which journey is open.
export function withFilters(draw, keep = []) {
  let latest = 0;
  const content = document.getElementById("content");
  const go = (filters) => {
    const mine = new URLSearchParams(location.search);
    const own = Object.fromEntries(keep.filter((k) => mine.get(k)).map((k) => [k, mine.get(k)]));
    history.replaceState(null, "", linkTo(location.pathname, filters, own));
    return run(filters);
  };
  const run = async (filters) => {
    const turn = ++latest;
    content.setAttribute("aria-busy", "true");
    // After the first draw, new content fades in rather than rising again.
    if (turn > 1) content.dataset.motion = "fade";
    try {
      await draw(filters, go, () => turn === latest);
      if (turn === 1) setTimeout(() => { delete document.documentElement.dataset.enter; }, 900);
    } catch (error) {
      if (turn === latest) blank(content, "This couldn't be loaded", error.message, { label: "Reset the filters", href: location.pathname });
    } finally {
      if (turn === latest) content.removeAttribute("aria-busy");
    }
  };
  run(readFilters());
}
export const ask = (path, filters) => fetchJson(`/api/ex/${path}?${queryOf(filters)}`);
// Signals and Graph read the raw events, which only come in the set periods.
export const askDays = (path, filters) => fetchJson(`/api/ex/${path}?days=${filters.days}`);

// A whole page with nothing to show: the console's one empty state, at page
// size. The icon follows the reason unless one is given.
export function blank(box, title, text, action, iconName) {
  const why = iconName ?? (/couldn't/i.test(title) ? "alert" : /too few|can't open/i.test(title) ? "shield" : /arriving/i.test(title) ? "clock" : "chart");
  box.className = "";
  box.replaceChildren(emptyState(why, title, text, action && { ...action, primary: true }, { page: true }));
}

// Too few people to show: a filter that narrows too far, or a new workspace.
// counts: what makes someone count on this page; tasks unless given.
export function tooSmall(box, report, filters, counts = null) {
  const least = report.method.kMin;
  if (Object.keys(filters.only).length) {
    return blank(box, "These filters describe too few people", `To protect privacy, results need at least ${least} people, and a filter can't leave out fewer than ${least}. Remove a filter or choose longer dates.`, { label: "Clear filters", href: `${location.pathname}?${queryOf({ ...filters, only: {} })}` });
  }
  // Signing in isn't enough: a person counts once they start a measured task.
  const soFar = typeof report.peopleSoFar === "number" ? ` So far ${report.peopleSoFar} of ${least}.` : "";
  const rule = counts ? `Charts appear once ${least} different people ${counts}.` : `Charts appear once ${least} different people have each tried a task, such as applying for leave or booking a meeting. Signing in alone doesn't count.`;
  blank(box, "Signals are arriving", `${rule}${soFar} The Demo workspace shows this page with data.`, { label: "See the signals", href: "/app/signals" });
}
