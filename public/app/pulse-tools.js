// orbit experience Pulse views beyond overview: commerce revenue, acquisition attribution,
// funnel builder, retention cohorts, and pages and paths. Each function draws
// one report the API returned (see src/routes/analysis.ts); fetching and the
// shared filters live in analytics.js. Text only: textContent, never HTML.

import { el, pill, typeInfo, formatNumber, renderKpis } from "/app/console.js";
import { renderTimeSeries, formatMetric } from "/app/charts.js";

const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

function money(value, currency) {
  if (value === null || value === undefined) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "GBP", maximumFractionDigits: 2 }).format(value);
  } catch {
    return formatNumber(value);
  }
}

// "+12% vs previous 30 days", or a plain note when there's nothing to compare.
function change(now, before, days) {
  if (now === null || now === undefined) return "No data yet";
  if (!before) return `Nothing in the previous ${days} days`;
  const diff = Math.round(((now - before) / before) * 100);
  return `${diff >= 0 ? "+" : ""}${diff}% vs previous ${days} days`;
}

function daysIn(report) {
  return Math.round((Date.parse(report.to) - Date.parse(report.from)) / 86_400_000) + 1;
}

function table(target, columns, rows, emptyText) {
  const thead = el("thead");
  const headRow = el("tr");
  for (const [label, cls] of columns) headRow.append(el("th", cls ?? "", label));
  thead.append(headRow);
  const body = el("tbody");
  for (const row of rows) body.append(row);
  if (rows.length === 0) {
    const line = el("tr");
    const cell = el("td", "empty", emptyText);
    cell.colSpan = columns.length;
    line.append(cell);
    body.append(line);
  }
  target.replaceChildren(thead, body);
}

function barCell(label, share, cls = "font-medium") {
  const cell = el("td");
  const wrap = el("div", "bar-cell");
  wrap.append(el("span", cls, label));
  const track = el("div", "bar-cell-track");
  const fill = el("div", "bar-cell-fill");
  fill.style.width = `${Math.max(3, Math.min(100, share))}%`;
  track.append(fill);
  wrap.append(track);
  cell.append(wrap);
  return cell;
}

// ---------- Revenue ----------

export function renderRevenue(report, metric, containers) {
  const { kpis, chart, eventSelect, sub } = containers;
  const options = report.availableEvents.map((e) => {
    const option = el("option", "", `Revenue from ${e.label}`);
    option.value = e.type;
    return option;
  });
  if (eventSelect.options.length !== options.length) eventSelect.replaceChildren(...options);
  if (report.event) eventSelect.value = report.event;
  eventSelect.hidden = options.length < 2;

  if (!report.totals) {
    renderKpis(kpis, []);
    chart.replaceChildren(el("div", "empty", "No event type carries a value yet. Revenue needs events with a number called value, like an order."));
    sub.textContent = "";
    return;
  }

  const t = report.totals;
  const p = report.previous;
  const days = daysIn(report);
  const cur = t.currency ?? p?.currency;
  renderKpis(kpis, [
    { label: "Revenue", value: money(t.revenue, cur), hint: change(t.revenue, p?.revenue, days), iconName: "chart" },
    { label: "Orders", value: t.orders, hint: `${t.buyers} buyers · ${t.repeatBuyers} ordered more than once`, iconName: "check" },
    { label: "Average order value", value: money(t.averageOrderValue, cur), hint: change(t.averageOrderValue, p?.averageOrderValue, days), iconName: "sparkles" },
    { label: "Revenue per visitor", value: money(t.revenuePerVisitor, cur), hint: `${t.buyerRate ?? 0}% of people bought`, iconName: "users" },
  ]);
  sub.textContent = `Counted from ${report.availableEvents.find((e) => e.type === report.event)?.label ?? report.event}. Hover a day to see orders and buyers.`;
  renderTimeSeries(chart, {
    ...report,
    currency: cur,
    money: ["revenue"],
    metricLabels: { revenue: "Revenue", orders: "Orders", buyers: "Buyers" },
  }, metric, "bar");
}

// ---------- Acquisition ----------

export function renderAcquisition(report, target, currency) {
  const total = report.rows.reduce((sum, r) => sum + r.people, 0);
  const best = Math.max(1, ...report.rows.map((r) => r.people));
  const label = typeInfo(report.event).label;
  const rows = report.rows.map((r) => {
    const line = el("tr");
    line.append(
      barCell(r.value, (r.people / best) * 100),
      el("td", "num", formatNumber(r.people)),
      el("td", "num", `${pct(r.people, total)}%`),
      el("td", "num", formatNumber(r.converters)),
      el("td", "num", `${pct(r.converters, r.people)}%`),
      el("td", "num", money(r.revenue, currency)),
      el("td", "num", r.people ? money(r.revenue / r.people, currency) : "—"),
    );
    return line;
  });
  table(target, [
    [report.byLabel], ["People", "num"], ["Share", "num"], [`Converted (${label})`, "num"],
    ["Conversion", "num"], ["Revenue", "num"], ["Revenue per person", "num"],
  ], rows, "No visits in this range.");
}

// ---------- Funnel builder ----------

export function renderBuilderSteps(target, steps, labelOf, onChange) {
  const items = steps.map((type, i) => {
    const item = el("li", "fb-step");
    item.append(el("span", "fb-step-num", String(i + 1)), el("span", "fb-step-name", labelOf(type)));
    const tools = el("span", "fb-step-tools");
    const up = el("button", "ghost sm", "↑");
    up.type = "button";
    up.setAttribute("aria-label", `Move ${labelOf(type)} earlier`);
    up.disabled = i === 0;
    up.addEventListener("click", () => {
      const next = [...steps];
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      onChange(next);
    });
    const remove = el("button", "ghost sm", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => onChange(steps.filter((_, j) => j !== i)));
    tools.append(up, remove);
    item.append(tools);
    return item;
  });
  target.replaceChildren(...items);
}

function duration(minutes) {
  if (minutes === null || minutes === undefined) return "";
  if (minutes < 1) return "under a minute";
  if (minutes < 90) return `${Math.round(minutes)} min`;
  if (minutes < 60 * 36) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

export function renderBuilderResult(report, target) {
  const start = report.steps[0]?.people ?? 0;
  const items = [];
  report.steps.forEach((step, i) => {
    if (i > 0) {
      const prev = report.steps[i - 1].people;
      const connector = el("li", "funnel-connector");
      const kept = pct(step.people, prev);
      const parts = [`${kept}% continue`, `${formatNumber(prev - step.people)} drop off`];
      if (step.medianMinutes !== null && step.medianMinutes !== undefined) parts.push(`typically ${duration(step.medianMinutes)} later`);
      connector.append(el("span", "", parts.join(" · ")));
      items.push(connector);
    }
    const item = el("li", "funnel-step");
    const head = el("div", "funnel-step-head");
    const title = el("div", "funnel-step-title");
    title.append(el("span", "funnel-step-num", String(i + 1)), el("span", "", step.label.replace(/^./, (c) => c.toUpperCase())));
    const nums = el("div", "funnel-step-nums");
    nums.append(el("strong", "", formatNumber(step.people)), el("span", "muted", ` people · ${pct(step.people, start)}% of step 1`));
    head.append(title, nums);
    const track = el("div", "funnel-track");
    const fill = el("div", "funnel-fill");
    fill.style.width = `${Math.max(2, pct(step.people, start))}%`;
    track.append(fill);
    item.append(head, track);
    items.push(item);
  });
  target.replaceChildren(...items);
}

// ---------- Retention ----------

export function renderRetention(report, target) {
  const cohorts = report.cohorts;
  const weeks = Math.max(1, ...cohorts.map((c) => (c.returns.at(-1)?.week ?? 0) + 1));
  const columns = [["First seen (week of)"], ["People", "num"]];
  for (let w = 0; w < weeks; w++) columns.push([w === 0 ? "Week 0" : `Week ${w}`, "num"]);
  const rows = cohorts.map((c) => {
    const line = el("tr");
    line.append(el("td", "nowrap", c.week), el("td", "num", formatNumber(c.size)));
    for (let w = 0; w < weeks; w++) {
      const found = c.returns.find((r) => r.week === w);
      const share = found ? pct(found.people, c.size) : 0;
      // Weeks that haven't happened yet for this cohort stay blank.
      const future = Date.parse(c.week) + w * 7 * 86_400_000 > Date.parse(report.to);
      const cell = el("td", "num cohort-cell", future ? "" : `${share}%`);
      if (!future) {
        cell.style.setProperty("--share", String(share / 100));
        cell.title = `${found?.people ?? 0} of ${c.size} people`;
      }
      line.append(cell);
    }
    return line;
  });
  table(target, columns, rows, "Nobody was first seen in this range.");
}

// ---------- Pages and paths ----------

export function renderPages(report, containers, onPick) {
  const { kpis, pagesTable, flow, flowSub } = containers;
  const t = report.totals;
  renderKpis(kpis, [
    { label: "Visits", value: t.visits, hint: "A new visit starts after 30 minutes away", iconName: "activity" },
    { label: "Pages per visit", value: t.visits ? (t.views / t.visits).toFixed(1) : "—", hint: `${formatNumber(t.views)} page views`, iconName: "layers" },
    { label: "Bounce rate", value: t.visits ? `${pct(t.bounces, t.visits)}%` : "—", hint: "Visits that saw one page only", iconName: "logout" },
  ]);

  const best = Math.max(1, ...report.pages.map((p) => p.views));
  const rows = report.pages.map((p) => {
    const line = el("tr", p.page === report.flow.page ? "is-selected" : "");
    line.tabIndex = 0;
    line.setAttribute("role", "button");
    line.setAttribute("aria-label", `Show the path through ${p.page}`);
    line.addEventListener("click", () => onPick(p.page));
    line.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onPick(p.page);
      }
    });
    line.append(
      barCell(p.page, (p.views / best) * 100, "mono font-medium"),
      el("td", "num", formatNumber(p.views)),
      el("td", "num", formatNumber(p.people)),
      el("td", "num", formatNumber(p.entries)),
      el("td", "num", `${pct(p.exits, p.views)}%`),
      el("td", "num", p.entries ? `${pct(p.bounces, p.entries)}%` : "—"),
    );
    return line;
  });
  table(pagesTable, [["Page"], ["Views", "num"], ["People", "num"], ["Entries", "num"], ["Exit rate", "num"], ["Bounce rate", "num"]], rows, "No page views in this range.");

  if (!report.flow.page) {
    flow.replaceChildren(el("p", "empty", "No page views in this range."));
    flowSub.textContent = "";
    return;
  }
  flowSub.textContent = `Through ${report.flow.page}, within the same visit`;
  const side = (title, items) => {
    const box = el("div", "flow-side");
    box.append(el("div", "wizard-side-label", title));
    const total = items.reduce((s, i) => s + i.views, 0);
    const list = el("ul", "flow-list");
    for (const item of items) {
      const li = el("li");
      const named = !item.page.startsWith("(");
      const name = el(named ? "button" : "span", named ? "flow-link mono" : "muted", item.page);
      if (named) {
        name.type = "button";
        name.addEventListener("click", () => onPick(item.page));
      }
      const share = pct(item.views, total);
      const track = el("div", "bar-cell-track");
      const fill = el("div", "bar-cell-fill");
      fill.style.width = `${Math.max(3, share)}%`;
      track.append(fill);
      li.append(name, el("span", "num text-xs muted", `${formatNumber(item.views)} · ${share}%`), track);
      list.append(li);
    }
    if (items.length === 0) list.append(el("li", "muted", "Nothing yet"));
    box.append(list);
    return box;
  };
  const middle = el("div", "flow-page");
  middle.append(pill(report.flow.page, "cyan"));
  flow.replaceChildren(side("Came from", report.flow.from), middle, side("Went to next", report.flow.to));
}

export { formatMetric };
