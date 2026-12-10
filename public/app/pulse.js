// Pulse product console: Experience Score, ACT/ACTT friction diagnostics, Approval SLA,
// multi-app adoption & workforce trait breakdown, custom funnels, retention, paths, and experiments.

import { GROUPS, PRODUCTS, setActiveMenu, setSidebarMenu } from "/app/shell.js";
import { el, fetchJson, formatNumber, icon, pill, pollForever, renderKpis, typeInfo } from "/app/console.js";
import { renderTimeSeries } from "/app/charts.js";
import {
  renderAcquisition,
  renderBuilderResult,
  renderBuilderSteps,
  renderPages,
  renderRetention,
  renderRevenue,
} from "/app/pulse-tools.js";

const BASE_VIEWS = {
  overview:    { label: "Overview",         icon: "chart",    title: "Pulse Overview",      text: "Track active people, signal trends, Experience Score, and primary workflow conversion." },
  friction:    { label: "Experience Score", icon: "zap",      title: "Friction & Experience", text: "Diagnose Experience Score pillars, per-task ACT/ACTT effort, approval SLAs, and drop-off points." },
  adoption:    { label: "App adoption",     icon: "layers",   title: "App Adoption & Reach", text: "Compare engagement across orbit channels and connected MSIL apps by plant, persona, shift, grade, or language." },
  funnels:     { label: "Funnels",          icon: "branch",   title: "Funnel Builder",      text: "Measure sequential completion across any 2 to 6 workspace signals." },
  retention:   { label: "Retention",        icon: "clock",    title: "Cohort Retention",    text: "Track recurring weekly habit formation across signals and cohorts." },
  pages:       { label: "Screens & paths",  icon: "eye",      title: "Screens & Paths",     text: "Explore top screens, entry/exit share, and preceding/next transitions." },
  experiments: { label: "Experiments",      icon: "sparkles", title: "Experiments",         text: "Evaluate control vs treatment variants across nudge and UX rollouts." },
  revenue:     { label: "Revenue",          icon: "activity", title: "Commerce Revenue",    text: "Order volume and revenue for commerce-enabled workspaces." },
};

const POLL_INTERVAL_MS = 5000;
const MAX_HOURLY_DAYS = 7;
const FUNNEL_PRESETS_KEY = "orbit.pulse.funnel";

const state = {
  view: "overview",
  metric: "events",
  granularity: "day",
  chartType: "line",
  traffic: "real",
  segment: "",
  source: "",
  adoptionBy: "locationId",
  revenueEvent: "",
  revenueMetric: "revenue",
  acqBy: "utmSource",
  acqModel: "firstTouch",
  retentionEvent: "",
  page: "",
  conversionLabel: "Completions",
  currency: "",
  commerceEnabled: false,
  todayIso: "",
  lastTrend: null,
  lastRevenue: null,
  schemas: [],
  funnelSteps: [],
  snapshots: {},
};

let poller = null;
const $ = (id) => document.getElementById(id);

function changed(key, data) {
  const next = JSON.stringify(data);
  if (state.snapshots[key] === next) return false;
  state.snapshots[key] = next;
  return true;
}

function setActiveButton(groupId, attr, value) {
  const group = $(groupId);
  if (!group) return;
  for (const btn of group.querySelectorAll(`button[data-${attr}]`)) {
    btn.setAttribute("aria-pressed", String(btn.dataset[attr] === value));
  }
}

function clearPresetHighlight() {
  for (const btn of document.querySelectorAll("#presets button")) btn.setAttribute("aria-pressed", "false");
}

function shiftDate(iso, deltaDays) {
  const ms = Date.parse(`${iso}T00:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function readControls() {
  const from = $("from").value;
  const to = $("to").value;
  if (!from || !to) return { problem: "Choose both a start date and an end date." };
  if (from > to) return { problem: "From date must be on or before To date." };
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  let granularity = state.granularity;
  if (days > MAX_HOURLY_DAYS && granularity === "hour") {
    granularity = "day";
    state.granularity = "day";
    setActiveButton("granularity-toggle", "granularity", "day");
  }
  const query = new URLSearchParams({ from, to, traffic: state.traffic });
  if (state.segment) query.set("segment", state.segment);
  if (state.source) query.set("source", state.source);
  return { query, granularity, dimension: $("dimension").value || "type" };
}

function dimensionValue(dim, value) {
  if (dim === "type") return labelOf(value);
  return value || "(unset)";
}

function renderTotals(totals, convLabel, expScore) {
  const items = [
    { label: "Active people", value: totals.people, hint: `${formatNumber(totals.visitors)} unique devices`, iconName: "users" },
    { label: "Signals", value: totals.events, hint: "Deduplicated in selected window", iconName: "activity" },
    { label: convLabel, value: totals.bookings, hint: "Primary goal event", iconName: "check" },
    {
      label: "Experience Score",
      value: expScore?.sampleSize ? `${expScore.score}/100` : "—",
      hint: expScore?.sampleSize ? `Weakest: ${expScore.weakestPillar} (${expScore.confidence} conf.)` : "Send task.* signals to score",
      iconName: "zap",
    },
  ];
  renderKpis($("totals"), items);
}

function renderPillarCards(expScore, container) {
  const pillars = expScore.pillars ?? [];
  const row = el("div", "mini-stats");
  for (const p of pillars) {
    const card = el("div", "mini-stat");
    const head = el("div", "stat-top");
    head.append(el("div", "stat-label", p.label));
    if (p.key === expScore.weakestPillar) head.append(pill("Weakest", "amber"));
    card.append(head, el("div", "stat-value", `${p.score}/100`));
    const track = el("div", "bar-cell-track");
    const fill = el("div", "bar-cell-fill");
    fill.style.width = `${Math.max(4, p.score)}%`;
    track.append(fill);
    card.append(track);
    row.append(card);
  }
  container.replaceChildren(row);
}

function renderOverviewExpSnapshot(expScore) {
  const card = $("overview-exp-card");
  if (!expScore || !expScore.pillars) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $("ov-exp-sub").textContent = `${expScore.sampleSize} measured task starts · ${expScore.coveragePct}% profile coverage · ${
    expScore.pulse?.positiveRate !== null && expScore.pulse?.positiveRate !== undefined
      ? `${expScore.pulse.positiveRate}% micro-pulse positive (${expScore.pulse.responses} responses)`
      : "No micro-pulse answers yet"
  }`;
  renderPillarCards(expScore, $("ov-exp-body"));
}

function renderBreakdown(report) {
  const table = el("table");
  const head = el("thead");
  const hrow = el("tr");
  for (const h of [report.dimension, "People", "Visitors", "Signals", state.conversionLabel]) {
    const th = el("th", ["People", "Visitors", "Signals", state.conversionLabel].includes(h) ? "num" : "", h);
    hrow.append(th);
  }
  head.append(hrow);

  const maxEvents = Math.max(1, ...report.rows.map((r) => r.events));
  const body = el("tbody");
  for (const row of report.rows) {
    const tr = el("tr");
    const dimCell = el("td");
    const barWrap = el("div", "bar-cell");
    barWrap.append(el("span", "font-medium", dimensionValue(report.dimension, row.value)));
    const track = el("div", "bar-cell-track");
    const fill = el("div", "bar-cell-fill");
    fill.style.width = `${Math.max(4, Math.round((row.events / maxEvents) * 100))}%`;
    track.append(fill);
    barWrap.append(track);
    dimCell.append(barWrap);
    tr.append(
      dimCell,
      el("td", "num", formatNumber(row.people)),
      el("td", "num", formatNumber(row.visitors)),
      el("td", "num", formatNumber(row.events)),
      el("td", "num", formatNumber(row.bookings)),
    );
    body.append(tr);
  }
  if (!report.rows.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No signals recorded in this window.");
    td.colSpan = 5;
    tr.append(td);
    body.append(tr);
  }
  const foot = el("tfoot");
  const totalRow = el("tr");
  totalRow.append(el("td", "", "Total (deduplicated)"));
  for (const key of ["people", "visitors", "events", "bookings"]) {
    totalRow.append(el("td", "num", formatNumber(report.totals[key])));
  }
  foot.append(totalRow);
  table.replaceChildren(head, body, foot);
  $("breakdown").replaceChildren(table);
}

function renderFunnel(report) {
  const startCount = report.steps[0]?.people ?? 0;
  const items = [];
  report.steps.forEach((step, index) => {
    const ofStart = startCount === 0 ? 0 : Math.round((step.people / startCount) * 100);
    if (index > 0) {
      const prev = report.steps[index - 1].people;
      const conv = prev === 0 ? 0 : Math.round((step.people / prev) * 100);
      const conn = el("li", "funnel-connector");
      conn.append(pill(`${conv}% step conv.`, conv >= 50 ? "green" : conv >= 20 ? "amber" : "grey"), el("span", "", `${formatNumber(prev - step.people)} dropped`));
      items.push(conn);
    }
    const li = el("li", "funnel-step");
    const head = el("div", "funnel-step-head");
    const title = el("div", "funnel-step-title");
    title.append(el("span", "funnel-step-num", index + 1), el("span", "", step.step));
    const nums = el("div", "funnel-step-nums");
    nums.append(el("strong", "", formatNumber(step.people)), el("span", "muted", `${ofStart}%`));
    head.append(title, nums);
    const track = el("div", "funnel-track");
    const fill = el("div", "funnel-fill");
    fill.style.width = `${startCount === 0 ? 0 : Math.max(ofStart, 2)}%`;
    track.append(fill);
    li.append(head, track);
    items.push(li);
  });
  $("funnel").replaceChildren(...items);
}

function renderFrictionView(expScore, stepFunnel, approvals) {
  renderKpis($("exp-hero"), [
    { label: "Experience Score", value: `${expScore.score}/100`, hint: `Confidence: ${expScore.confidence} (${formatNumber(expScore.sampleSize)} starts)`, iconName: "zap" },
    { label: "Micro-Pulse +ve", value: expScore.pulse?.positiveRate !== null && expScore.pulse?.positiveRate !== undefined ? `${expScore.pulse.positiveRate}%` : "—", hint: `${formatNumber(expScore.pulse?.responses ?? 0)} responses`, iconName: "check" },
    { label: "Avg approval SLA", value: approvals.totals.avgMsToDecide !== null ? `${(approvals.totals.avgMsToDecide / 1000).toFixed(1)}s` : "—", hint: `P50: ${approvals.totals.p50MsToDecide !== null ? `${(approvals.totals.p50MsToDecide / 1000).toFixed(1)}s` : "—"}`, iconName: "clock" },
    { label: "Undo rate", value: approvals.totals.undoRatePct !== null ? `${approvals.totals.undoRatePct}%` : "—", hint: `${formatNumber(approvals.totals.undoneCount)} of ${formatNumber(approvals.totals.decisions)} undone`, iconName: "alert" },
  ]);

  $("exp-confidence").textContent = `Weakest pillar: ${expScore.weakestPillar} · Profile coverage: ${expScore.coveragePct}%`;
  renderPillarCards(expScore, $("exp-pillars"));

  // Per-task ACT & ACTT table
  const tTable = el("table");
  tTable.innerHTML = `<thead><tr><th>Task</th><th class="num">Starts</th><th class="num">Completions</th><th class="num">Completion %</th><th class="num">Avg ACT (clicks)</th><th class="num">Avg ACTT (sec)</th><th class="num">Score</th></tr></thead>`;
  const tbody = el("tbody");
  if (!expScore.tasks?.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No task.started / task.completed signals recorded yet.");
    td.colSpan = 7;
    tr.append(td);
    tbody.append(tr);
  } else {
    for (const t of expScore.tasks) {
      const tr = el("tr");
      const scoreCell = el("td", "num");
      scoreCell.append(pill(`${t.score}/100`, t.score >= 80 ? "green" : t.score >= 60 ? "amber" : "red"));
      tr.append(
        el("td", "font-medium", t.task),
        el("td", "num", formatNumber(t.starts)),
        el("td", "num", formatNumber(t.completions)),
        el("td", "num", t.completionRate !== null ? `${t.completionRate}%` : "—"),
        el("td", "num", t.avgClicks !== null ? String(t.avgClicks) : "—"),
        el("td", "num", t.avgMs !== null ? `${(t.avgMs / 1000).toFixed(1)}s` : "—"),
        scoreCell,
      );
      tbody.append(tr);
    }
  }
  tTable.append(tbody);
  $("exp-tasks").replaceChildren(tTable);

  // Approvals breakdown
  const appWrap = $("approvals-body");
  if (!approvals.bySource?.length) {
    appWrap.replaceChildren(el("p", "muted", "No approval.decided or request.committed signals in this range."));
  } else {
    const tableWrap = el("div", "table-wrap");
    const aTable = el("table");
    aTable.innerHTML = `<thead><tr><th>Approval source</th><th class="num">Decisions</th><th class="num">Undone</th><th class="num">Committed</th><th class="num">Undo %</th><th class="num">Avg turnaround</th></tr></thead>`;
    const ab = el("tbody");
    for (const r of approvals.bySource) {
      const tr = el("tr");
      tr.append(
        el("td", "font-medium", r.source),
        el("td", "num", formatNumber(r.decisions)),
        el("td", "num", formatNumber(r.undoneCount)),
        el("td", "num", formatNumber(r.committed)),
        el("td", "num", r.undoRatePct !== null ? `${r.undoRatePct}%` : "—"),
        el("td", "num", r.avgMsToDecide !== null ? `${(r.avgMsToDecide / 1000).toFixed(1)}s` : "—"),
      );
      ab.append(tr);
    }
    aTable.append(ab);
    tableWrap.append(aTable);
    const pills = el("div", "segment-pills");
    for (const a of approvals.byAction ?? []) pills.append(pill(`${a.action}: ${formatNumber(a.count)}`, "blue"));
    appWrap.replaceChildren(tableWrap, pills);
  }

  // Step drop-offs
  const dTable = el("table");
  dTable.innerHTML = `<thead><tr><th>Task</th><th>Abandoned at step</th><th class="num">Abandons</th><th class="num">Avg elapsed before drop</th></tr></thead>`;
  const db = el("tbody");
  if (!stepFunnel.dropoffs?.length) {
    const tr = el("tr");
    const td = el("td", "empty", "Zero task.abandoned drop-offs recorded in this window.");
    td.colSpan = 4;
    tr.append(td);
    db.append(tr);
  } else {
    for (const d of stepFunnel.dropoffs) {
      const tr = el("tr");
      tr.append(
        el("td", "font-medium", d.task),
        el("td", "", d.step),
        el("td", "num", formatNumber(d.abandons)),
        el("td", "num", d.avgMs !== null ? `${(d.avgMs / 1000).toFixed(1)}s` : "—"),
      );
      db.append(tr);
    }
  }
  dTable.append(db);
  $("step-funnel").replaceChildren(dTable);
}

function renderAdoptionView(adoption, acqReport) {
  const multiPct = adoption.totals.totalPeople > 0
    ? `${Math.round((adoption.totals.multiAppPeople / adoption.totals.totalPeople) * 100)}%`
    : "0%";
  renderKpis($("adoption-kpis"), [
    { label: "Active people", value: adoption.totals.totalPeople, hint: "Across selected filters", iconName: "users" },
    { label: "Multi-app users", value: adoption.totals.multiAppPeople, hint: `${multiPct} use 2+ connected apps`, iconName: "layers" },
    { label: "Active apps", value: adoption.totals.activeSources, hint: "Sending verified telemetry", iconName: "activity" },
    { label: "Slice attribute", value: adoption.byLabel, hint: `${adoption.traits.length} distinct cohorts`, iconName: "branch" },
  ]);

  const aTable = el("table");
  aTable.innerHTML = `<thead><tr><th>Application / Channel</th><th>Kind</th><th class="num">People</th><th class="num">Signals</th><th class="num">${state.conversionLabel}</th><th class="num">Avg ACT</th><th class="num">Avg ACTT</th></tr></thead>`;
  const ab = el("tbody");
  if (!adoption.apps?.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No app signals yet.");
    td.colSpan = 7;
    tr.append(td);
    ab.append(tr);
  } else {
    const maxP = Math.max(1, ...adoption.apps.map((r) => r.people));
    for (const app of adoption.apps) {
      const tr = el("tr");
      const nameTd = el("td");
      const wrap = el("div", "bar-cell");
      wrap.append(el("span", "font-medium", app.name));
      const track = el("div", "bar-cell-track");
      const fill = el("div", "bar-cell-fill");
      fill.style.width = `${Math.max(4, Math.round((app.people / maxP) * 100))}%`;
      track.append(fill);
      wrap.append(track);
      nameTd.append(wrap);
      const kindTd = el("td");
      kindTd.append(pill(app.kind, app.kind === "server" ? "purple" : "cyan"));
      tr.append(
        nameTd,
        kindTd,
        el("td", "num", formatNumber(app.people)),
        el("td", "num", formatNumber(app.events)),
        el("td", "num", formatNumber(app.completions)),
        el("td", "num", app.avgClicks !== null ? String(app.avgClicks) : "—"),
        el("td", "num", app.avgMs !== null ? `${(app.avgMs / 1000).toFixed(1)}s` : "—"),
      );
      ab.append(tr);
    }
  }
  aTable.append(ab);
  $("adoption-apps").replaceChildren(aTable);

  const tTable = el("table");
  tTable.innerHTML = `<thead><tr><th>${adoption.byLabel}</th><th class="num">People</th><th class="num">Signals</th><th class="num">${state.conversionLabel}</th><th class="num">Apps used</th></tr></thead>`;
  const tb = el("tbody");
  if (!adoption.traits?.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No profile trait matches in this range.");
    td.colSpan = 5;
    tr.append(td);
    tb.append(tr);
  } else {
    for (const r of adoption.traits) {
      const tr = el("tr");
      tr.append(
        el("td", "font-medium", r.value),
        el("td", "num", formatNumber(r.people)),
        el("td", "num", formatNumber(r.events)),
        el("td", "num", formatNumber(r.completions)),
        el("td", "num", formatNumber(r.appsUsed)),
      );
      tb.append(tr);
    }
  }
  tTable.append(tb);
  $("adoption-traits").replaceChildren(tTable);

  renderAcquisition(acqReport, $("acq-table"), state.currency);
}

function renderExperimentsTable(report) {
  const table = el("table");
  table.innerHTML = `<thead><tr><th>Experiment</th><th>Variant</th><th class="num">Exposed people</th><th class="num">Completions</th><th class="num">Avg ACT</th><th class="num">Avg ACTT</th></tr></thead>`;
  const body = el("tbody");
  if (!report.experiments?.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No experiment exposures recorded in this window yet.");
    td.colSpan = 6;
    tr.append(td);
    body.append(tr);
  } else {
    for (const x of report.experiments) {
      const tr = el("tr");
      const varTd = el("td");
      varTd.append(pill(x.variant, x.variant === "treatment" ? "indigo" : "grey"));
      tr.append(
        el("td", "font-medium", x.experimentKey),
        varTd,
        el("td", "num", formatNumber(x.exposedPeople)),
        el("td", "num", formatNumber(x.completions)),
        el("td", "num", x.avgClicks !== null ? String(x.avgClicks) : "—"),
        el("td", "num", x.avgMs !== null ? `${(x.avgMs / 1000).toFixed(1)}s` : "—"),
      );
      body.append(tr);
    }
  }
  table.append(body);
  $("experiments-table").replaceChildren(table);
}

function labelOf(type) {
  const schema = state.schemas.find((s) => s.type === type);
  return schema ? schema.labelPlural.replace(/^./, (c) => c.toUpperCase()) : typeInfo(type).label;
}

function setFunnelSteps(steps) {
  state.funnelSteps = steps;
  try {
    localStorage.setItem(FUNNEL_PRESETS_KEY, JSON.stringify(steps));
  } catch {
    // ignore storage restriction
  }
  poller?.trigger();
}

function funnelPresets() {
  const has = (t) => state.schemas.some((s) => s.type === t);
  const presets = [];
  const taskFlow = ["screen.viewed", "task.started", "task.completed"].filter(has);
  if (taskFlow.length === 3) presets.push({ label: "Task flow", steps: taskFlow });
  const onboarding = ["screen.viewed", "flow.step", "task.completed"].filter(has);
  if (onboarding.length === 3) presets.push({ label: "Onboarding flow", steps: onboarding });
  const approval = ["screen.viewed", "approval.decided", "request.committed"].filter(has);
  if (approval.length === 3) presets.push({ label: "Approval SLA", steps: approval });
  const nudge = ["nudge.displayed", "nudge.clicked"].filter(has);
  if (nudge.length === 2) presets.push({ label: "Nudge CTR", steps: nudge });
  const shop = ["page.viewed", "product.viewed", "cart.item_added", "checkout.started", "order.completed"].filter(has);
  if (shop.length >= 3) presets.push({ label: "Shop to order", steps: shop });
  return presets;
}

function availableViews() {
  return Object.entries(BASE_VIEWS).filter(([key]) => key !== "revenue" || state.commerceEnabled);
}

function showView(view) {
  const allowed = new Set(availableViews().map(([k]) => k));
  const next = allowed.has(view) ? view : "overview";
  state.view = next;
  for (const node of document.querySelectorAll(".view")) node.hidden = node.dataset.view !== next;
  $("view-title").textContent = BASE_VIEWS[next].title;
  $("view-description").textContent = BASE_VIEWS[next].text;
  setActiveMenu(`view-${next}`);
  history.replaceState(null, "", next === "overview" ? "/app/pulse" : `/app/pulse#${next}`);
  poller?.trigger();
}

function redrawTrendOnly() {
  if (state.lastTrend) renderTimeSeries($("trend"), state.lastTrend, state.metric, state.chartType);
}

function applyPreset(days) {
  if (!state.todayIso) return;
  $("to").value = state.todayIso;
  $("from").value = shiftDate(state.todayIso, -(days - 1));
  setActiveButton("presets", "days", String(days));
  if (days === 1) {
    state.granularity = "hour";
    setActiveButton("granularity-toggle", "granularity", "hour");
  } else if (days > MAX_HOURLY_DAYS && state.granularity === "hour") {
    state.granularity = "day";
    setActiveButton("granularity-toggle", "granularity", "day");
  }
  poller?.trigger();
}

async function refresh() {
  const controls = readControls();
  $("controls-message").textContent = controls.problem ?? "";
  if (controls.problem) return;
  const { query, granularity, dimension } = controls;
  const view = state.view;

  if (view === "overview") {
    const [trend, breakdown, funnel, expScore] = await Promise.all([
      fetchJson(`/api/reports/trend?${query}&granularity=${granularity}`),
      fetchJson(`/api/reports/breakdown?${query}&dimension=${dimension}`),
      fetchJson(`/api/reports/funnel?${query}`),
      fetchJson(`/api/reports/experience-score?${query}`),
    ]);
    state.lastTrend = trend;
    if (trend.conversionLabel) {
      state.conversionLabel = trend.conversionLabel;
      const convBtn = $("metric-conversion-btn");
      if (convBtn) convBtn.textContent = trend.conversionLabel;
    }
    $("range-note").textContent = `${trend.timeZone}${state.source ? ` · ${state.source}` : ""}`;
    if (changed("overview", [trend, breakdown, funnel, expScore, state.metric, state.chartType])) {
      renderTotals(trend.totals, state.conversionLabel, expScore);
      renderOverviewExpSnapshot(expScore);
      renderTimeSeries($("trend"), trend, state.metric, state.chartType);
      renderBreakdown(breakdown);
      renderFunnel(funnel);
    }
  } else if (view === "friction") {
    const [expScore, stepFunnel, approvals] = await Promise.all([
      fetchJson(`/api/reports/experience-score?${query}`),
      fetchJson(`/api/reports/step-funnel?${query}`),
      fetchJson(`/api/reports/approvals?${query}`),
    ]);
    if (changed("friction", [expScore, stepFunnel, approvals])) {
      renderFrictionView(expScore, stepFunnel, approvals);
    }
  } else if (view === "adoption") {
    query.set("by", state.adoptionBy);
    const acqQuery = new URLSearchParams(query);
    acqQuery.set("by", state.acqBy);
    acqQuery.set("model", state.acqModel);
    if (state.revenueEvent) acqQuery.set("event", state.revenueEvent);
    const [adoption, acqReport] = await Promise.all([
      fetchJson(`/api/reports/adoption?${query}`),
      fetchJson(`/api/reports/acquisition?${acqQuery}`),
    ]);
    if (changed("adoption", [adoption, acqReport])) {
      renderAdoptionView(adoption, acqReport);
    }
  } else if (view === "funnels") {
    renderBuilderSteps($("fb-steps"), state.funnelSteps, labelOf, setFunnelSteps);
    if (state.funnelSteps.length < 2) {
      $("fb-message").textContent = "Add at least two steps.";
      $("fb-result").replaceChildren();
      state.snapshots.funnels = "";
      return;
    }
    $("fb-message").textContent = "";
    query.set("steps", state.funnelSteps.join(","));
    const report = await fetchJson(`/api/reports/funnel-builder?${query}`);
    if (changed("funnels", report)) renderBuilderResult(report, $("fb-result"));
  } else if (view === "retention") {
    if (state.retentionEvent) query.set("event", state.retentionEvent);
    const report = await fetchJson(`/api/reports/retention?${query}`);
    if (changed("retention", report)) renderRetention(report, $("ret-table"));
  } else if (view === "pages") {
    if (state.page) query.set("page", state.page);
    const report = await fetchJson(`/api/reports/pages?${query}`);
    if (changed("pages", report)) {
      renderPages(report, { kpis: $("pages-kpis"), pagesTable: $("pages-table"), flow: $("flow"), flowSub: $("flow-sub") }, (page) => {
        state.page = page;
        poller?.trigger();
      });
    }
  } else if (view === "experiments") {
    const report = await fetchJson(`/api/reports/experiments?${query}`);
    if (changed("experiments", report)) renderExperimentsTable(report);
  } else if (view === "revenue" && state.commerceEnabled) {
    if (state.revenueEvent) query.set("event", state.revenueEvent);
    const report = await fetchJson(`/api/reports/revenue?${query}`);
    state.lastRevenue = report;
    state.currency = report.totals?.currency ?? state.currency;
    if (changed("revenue", [report, state.revenueMetric])) {
      renderRevenue(report, state.revenueMetric, {
        kpis: $("revenue-kpis"),
        chart: $("revenue-chart"),
        eventSelect: $("revenue-event"),
        sub: $("revenue-sub"),
      });
    }
  }
}

function buildSidebar() {
  setSidebarMenu(
    [
      {
        label: "Pulse",
        items: availableViews().map(([key, v]) => ({ id: `view-${key}`, label: v.label, icon: v.icon, active: key === state.view })),
      },
      {
        label: "Quick ranges",
        items: [
          { id: "range-7", label: "Last 7 days", icon: "clock" },
          { id: "range-30", label: "Last 30 days", icon: "clock" },
          { id: "range-90", label: "Last 90 days", icon: "clock" },
        ],
      },
      {
        label: "Workspace",
        items: [{ id: "overview", label: "Overview", icon: "home", href: "/app" }],
      },
      ...GROUPS.map((g) => ({
        label: g,
        items: PRODUCTS.filter((p) => p.group === g && p.slug !== "pulse").map((p) => ({
          id: p.slug,
          label: p.name,
          icon: p.icon,
          href: p.path,
        })),
      })),
    ],
    (menuId) => {
      if (menuId.startsWith("view-")) showView(menuId.replace("view-", ""));
      else if (menuId.startsWith("range-")) applyPreset(Number(menuId.replace("range-", "")));
    },
  );
}

function wireControls() {
  $("open-friction-btn")?.addEventListener("click", () => showView("friction"));
  $("source-select")?.addEventListener("change", () => {
    state.source = $("source-select").value;
    poller?.trigger();
  });
  $("audience")?.addEventListener("change", () => {
    state.segment = $("audience").value;
    poller?.trigger();
  });
  $("adoption-by")?.addEventListener("change", () => {
    state.adoptionBy = $("adoption-by").value;
    poller?.trigger();
  });
  $("revenue-event")?.addEventListener("change", () => {
    state.revenueEvent = $("revenue-event").value;
    poller?.trigger();
  });
  $("revenue-metric")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-metric]");
    if (!btn) return;
    state.revenueMetric = btn.dataset.metric;
    setActiveButton("revenue-metric", "metric", state.revenueMetric);
    if (state.lastRevenue) {
      state.snapshots.revenue = "";
      renderRevenue(state.lastRevenue, state.revenueMetric, {
        kpis: $("revenue-kpis"),
        chart: $("revenue-chart"),
        eventSelect: $("revenue-event"),
        sub: $("revenue-sub"),
      });
    }
  });
  $("acq-by")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-by]");
    if (!btn) return;
    state.acqBy = btn.dataset.by;
    setActiveButton("acq-by", "by", state.acqBy);
    poller?.trigger();
  });
  $("acq-model")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-model]");
    if (!btn) return;
    state.acqModel = btn.dataset.model;
    setActiveButton("acq-model", "model", state.acqModel);
    poller?.trigger();
  });
  $("fb-add-btn")?.addEventListener("click", () => {
    const type = $("fb-add").value;
    if (!type) return;
    if (state.funnelSteps.length >= 6) {
      $("fb-message").textContent = "A funnel can have at most 6 steps.";
      return;
    }
    setFunnelSteps([...state.funnelSteps, type]);
  });
  $("ret-event")?.addEventListener("change", () => {
    state.retentionEvent = $("ret-event").value;
    poller?.trigger();
  });
  $("presets")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-days]");
    if (btn) applyPreset(Number(btn.dataset.days));
  });
  for (const id of ["from", "to"]) {
    $(id)?.addEventListener("change", () => {
      clearPresetHighlight();
      poller?.trigger();
    });
  }
  $("traffic-toggle")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-traffic]");
    if (!btn) return;
    state.traffic = btn.dataset.traffic;
    setActiveButton("traffic-toggle", "traffic", state.traffic);
    poller?.trigger();
  });
  $("metric-toggle")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-metric]");
    if (!btn) return;
    state.metric = btn.dataset.metric;
    setActiveButton("metric-toggle", "metric", state.metric);
    redrawTrendOnly();
  });
  $("granularity-toggle")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-granularity]");
    if (!btn) return;
    state.granularity = btn.dataset.granularity;
    setActiveButton("granularity-toggle", "granularity", state.granularity);
    poller?.trigger();
  });
  $("chart-type-toggle")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-chart]");
    if (!btn) return;
    state.chartType = btn.dataset.chart;
    setActiveButton("chart-type-toggle", "chart", state.chartType);
    redrawTrendOnly();
  });
  $("dimension")?.addEventListener("change", () => poller?.trigger());
  $("controls")?.addEventListener("submit", (event) => event.preventDefault());

  const liveBtn = $("toggle-live");
  liveBtn?.addEventListener("click", () => {
    if (!poller) return;
    const nextPaused = !poller.isPaused();
    poller.setPaused(nextPaused);
    liveBtn.textContent = nextPaused ? "Auto-refresh: Off" : "Auto-refresh: 5s";
  });

  const refreshBtn = $("refresh-now");
  if (refreshBtn) {
    refreshBtn.replaceChildren(icon("refresh", "icon-sm"), el("span", "", "Refresh"));
    refreshBtn.addEventListener("click", () => poller?.trigger());
  }

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      state.snapshots = {};
      poller?.trigger();
    }, 120);
  });
}

async function start() {
  const [session, defaults, segments, schemas, sourcesRes] = await Promise.all([
    fetchJson("/api/session"),
    fetchJson("/api/reports/funnel"),
    fetchJson("/api/segments"),
    fetchJson("/api/schemas"),
    fetchJson("/api/sources"),
  ]);

  state.commerceEnabled = session?.workspace?.features?.commerce === true;
  buildSidebar();
  wireControls();

  if (defaults.conversionLabel) {
    state.conversionLabel = defaults.conversionLabel;
    const convBtn = $("metric-conversion-btn");
    if (convBtn) convBtn.textContent = defaults.conversionLabel;
  }
  if (Array.isArray(defaults.availableDimensions) && defaults.availableDimensions.length > 0) {
    $("dimension").replaceChildren(
      ...defaults.availableDimensions.map((d) => {
        const opt = el("option", "", d.label);
        opt.value = d.key;
        return opt;
      }),
    );
  }
  state.todayIso = defaults.to;
  $("from").value = defaults.from;
  $("to").value = defaults.to;

  for (const src of sourcesRes.sources ?? []) {
    const opt = el("option", "", `${src.name} (${src.kind})`);
    opt.value = src.id;
    $("source-select").append(opt);
  }

  $("audience").append(
    ...segments.segments.map((s) => {
      const opt = el("option", "", `${s.name} (${formatNumber(s.size)})`);
      opt.value = s.id;
      return opt;
    }),
  );

  state.schemas = schemas.schemas.filter((s) => s.type !== "smoke.test");
  const eventOptions = state.schemas.map((s) => {
    const opt = el("option", "", labelOf(s.type));
    opt.value = s.type;
    return opt;
  });
  $("fb-add").replaceChildren(...eventOptions.map((o) => o.cloneNode(true)));
  const anything = el("option", "", "Any activity counts as coming back");
  anything.value = "";
  $("ret-event").replaceChildren(
    anything,
    ...eventOptions.map((o) => {
      const copy = o.cloneNode(true);
      copy.textContent = `Coming back means: ${o.textContent.toLowerCase()}`;
      return copy;
    }),
  );

  const presets = funnelPresets();
  $("fb-presets").replaceChildren(
    ...presets.map((p) => {
      const btn = el("button", "secondary sm", p.label);
      btn.type = "button";
      btn.addEventListener("click", () => setFunnelSteps(p.steps));
      return btn;
    }),
  );
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(FUNNEL_PRESETS_KEY) ?? "null");
  } catch {
    saved = null;
  }
  const known = new Set(state.schemas.map((s) => s.type));
  state.funnelSteps = Array.isArray(saved) && saved.length >= 2 && saved.every((t) => known.has(t)) ? saved : (presets[0]?.steps ?? []);

  const fromHash = location.hash.slice(1);
  poller = pollForever(refresh, POLL_INTERVAL_MS);
  showView(fromHash || "overview");
  window.addEventListener("hashchange", () => {
    const v = location.hash.slice(1) || "overview";
    if (v !== state.view) showView(v);
  });
}

start().catch((error) => {
  $("controls-message").textContent = error.message;
});
