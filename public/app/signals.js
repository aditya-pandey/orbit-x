// Signals product console: live multi-app signal stream, quarantine inspector, and active JSON Schema contracts.

import { GROUPS, PRODUCTS, setActiveMenu, setMenuBadge, setSidebarMenu } from "/app/shell.js";
import {
  copyButton,
  describeEvent,
  el,
  fetchJson,
  formatDateTime,
  formatNumber,
  formatRelative,
  formatTime,
  icon,
  pill,
  pollForever,
  renderKpis,
  shortId,
  typeInfo,
} from "/app/console.js";

const VIEWS = ["stream", "quarantine", "schemas"];

let currentView = "stream";
let traffic = "real";
let sourceFilter = "all";
let searchQuery = "";
let lastEvents = [];
let lastRejected = [];
let lastSchemas = [];
let sourcesById = new Map();
const seenEventIds = new Set();

function showView(view) {
  currentView = VIEWS.includes(view) ? view : "stream";
  setActiveMenu(currentView);
  for (const v of VIEWS) {
    const node = document.getElementById(`view-${v}`);
    if (node) node.hidden = v !== currentView;
  }
  history.replaceState(null, "", currentView === "stream" ? "/app/signals" : `/app/signals#${currentView}`);
}

setSidebarMenu(
  [
    {
      label: "Signals",
      items: [
        { id: "stream", label: "Live stream", icon: "activity", active: true },
        { id: "quarantine", label: "Quarantine", icon: "alert", badge: 0 },
        { id: "schemas", label: "Contracts", icon: "layers", badge: 0 },
      ],
    },
    {
      label: "Workspace",
      items: [
        { id: "overview", label: "Overview", icon: "home", href: "/app" },
        { id: "connect", label: "Connect apps", icon: "plus", href: "/app/connect" },
        { id: "destinations", label: "Destinations", icon: "send", href: "/app/destinations" },
      ],
    },
    ...GROUPS.map((g) => ({
      label: g,
      items: PRODUCTS.filter((p) => p.group === g && p.slug !== "signals").map((p) => ({
        id: p.slug,
        label: p.name,
        icon: p.icon,
        href: p.path,
      })),
    })),
  ],
  (id) => showView(id),
);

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
      e.eventId,
      e.memberNumber ?? "",
      e.visitorId ?? "",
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
    const td = el("td", "empty", lastEvents.length ? "No signals match the active filters." : "No signals collected yet. Connect an app or run the SDK tryout.");
    td.colSpan = 5;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  const rows = [];
  for (const e of filtered) {
    const isNew = seenEventIds.size > 0 && !seenEventIds.has(e.eventId);
    const tr = el("tr", isNew ? "is-new" : "");

    const timeTd = el("td", "nowrap");
    timeTd.append(el("div", "", formatTime(e.ts)), el("div", "text-sm muted", formatRelative(e.ts)));

    const info = typeInfo(e.type);
    const sigTd = el("td");
    const sigTop = el("div", "detail-badges");
    sigTop.append(pill(info.label, info.tone));
    if (e.isTest) sigTop.append(pill("Test", "amber"));
    if (e.likelyDuplicate) sigTop.append(pill("Duplicate", "grey"));
    const desc = el("div", "font-medium", describeEvent(e));
    const rawCode = el("code", "type-raw", e.type);
    const details = el("details");
    const summary = el("summary", "", "Inspect payload");
    const pre = el("pre", "", JSON.stringify({ eventId: e.eventId, sourceId: e.sourceId, payload: e.payload }, null, 2));
    details.append(summary, pre);
    sigTd.append(sigTop, desc, rawCode, details);

    const appTd = el("td", "nowrap");
    appTd.append(pill(sourceLabel(e.sourceId), e.sourceId ? "blue" : "grey"));

    const personTd = el("td", "nowrap");
    if (e.memberNumber) {
      const link = el("a", "table-link");
      link.href = `/app/profiles?id=${encodeURIComponent(e.memberNumber)}`;
      link.append(el("span", "mono", e.memberNumber), icon("arrowRight", "icon-sm"));
      personTd.append(link);
    } else if (e.visitorId) {
      const link = el("a", "table-link");
      link.href = `/app/profiles?id=${encodeURIComponent(e.visitorId)}`;
      link.append(el("span", "muted", "Anonymous"), icon("arrowRight", "icon-sm"));
      personTd.append(link);
    } else {
      personTd.append(el("span", "muted", "Server batch"));
    }

    const devTd = el("td", "nowrap");
    if (e.visitorId) devTd.append(copyButton(e.visitorId, shortId(e.visitorId)));
    else devTd.append(el("span", "muted", "—"));

    tr.append(timeTd, sigTd, appTd, personTd, devTd);
    rows.push(tr);
  }
  for (const e of lastEvents) seenEventIds.add(e.eventId);
  tbody.replaceChildren(...rows);
}

function renderRejected() {
  const tbody = document.getElementById("rejected-body");
  const badge = document.getElementById("rejected-count");
  if (badge) badge.textContent = String(lastRejected.length);

  if (!lastRejected.length) {
    const tr = el("tr");
    const td = el("td", "empty", "Clean stream — no quarantined payloads.");
    td.colSpan = 4;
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
      const raw = el("td");
      if (r.rawBody) {
        const det = el("details");
        det.append(el("summary", "", "Raw payload"), el("pre", "", r.rawBody));
        raw.append(det);
      } else {
        raw.append(el("span", "muted", "—"));
      }
      tr.append(when, code, msg, raw);
      return tr;
    }),
  );
}

function renderSchemas() {
  const tbody = document.getElementById("schemas-body");
  if (!lastSchemas.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No schemas configured yet.");
    td.colSpan = 6;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  tbody.replaceChildren(
    ...lastSchemas.map((s) => {
      const tr = el("tr");
      const typeTd = el("td");
      typeTd.append(el("code", "mono", s.type));
      const det = el("details");
      det.append(el("summary", "", "JSON Schema"), el("pre", "", JSON.stringify(s.payloadSchema, null, 2)));
      typeTd.append(det);

      const kindTd = el("td", "nowrap");
      kindTd.append(pill(s.sourceKind, s.sourceKind === "server" ? "purple" : "cyan"));

      const labelTd = el("td", "", `${s.labelSingular} / ${s.labelPlural}`);

      const reqTd = el("td");
      const req = s.payloadSchema?.required ?? [];
      if (req.length) {
        const wrap = el("div", "detail-badges");
        for (const f of req) wrap.append(pill(f, "grey"));
        reqTd.append(wrap);
      } else {
        reqTd.append(el("span", "muted", "Optional"));
      }

      const countTd = el("td", "num", formatNumber(s.eventCount));
      const seenTd = el("td", "nowrap", s.lastSeen ? formatRelative(s.lastSeen) : "Never");

      tr.append(typeTd, kindTd, labelTd, reqTd, countTd, seenTd);
      return tr;
    }),
  );
}

async function refresh() {
  const [summary, eventsRes, rejectedRes, schemasRes, sourcesRes] = await Promise.all([
    fetchJson("/api/summary"),
    fetchJson(`/api/events?limit=80&traffic=${encodeURIComponent(traffic)}`),
    fetchJson("/api/rejected?limit=50"),
    fetchJson("/api/schemas"),
    fetchJson("/api/sources"),
  ]);

  const sources = sourcesRes.sources ?? [];
  sourcesById = new Map(sources.map((s) => [s.id, s]));
  renderSourceOptions(sources);

  renderKpis(document.getElementById("stats"), [
    { label: "Signals (24h)", value: summary.eventsLast24h, hint: `${formatNumber(summary.events)} real all time`, iconName: "activity" },
    { label: "Test traffic", value: summary.testEvents, hint: "Excluded from Pulse reports", iconName: "shield" },
    { label: "Quarantined (24h)", value: summary.rejectedLast24h, hint: `${formatNumber(summary.rejected)} refused all time`, iconName: "alert" },
    { label: "Active apps", value: sources.filter((s) => s.active).length, hint: `${sources.length} registered sources`, iconName: "layers" },
  ]);

  lastEvents = eventsRes.events ?? [];
  lastRejected = rejectedRes.rejected ?? [];
  lastSchemas = schemasRes.schemas ?? [];

  setMenuBadge("quarantine", summary.rejectedLast24h);
  setMenuBadge("schemas", lastSchemas.length);

  renderStream();
  renderRejected();
  renderSchemas();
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
});

document.getElementById("refresh-btn")?.addEventListener("click", () => {
  poller.trigger();
});

showView(location.hash.replace(/^#/, ""));
window.addEventListener("hashchange", () => showView(location.hash.replace(/^#/, "")));
