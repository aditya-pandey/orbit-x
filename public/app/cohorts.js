// Cohorts product console: directory of live workforce & behavioral segments, rule chip explanations, membership tabs, and segment builder.

import { GROUPS, PRODUCTS, setActiveMenu, setMenuBadge, setSidebarMenu } from "/app/shell.js";
import {
  el,
  fetchJson,
  formatDateTime,
  formatNumber,
  formatRelative,
  icon,
  pill,
  pollForever,
  renderKpis,
  typeInfo,
} from "/app/console.js";

const POLL_INTERVAL_MS = 5000;
const $ = (id) => document.getElementById(id);

const EVENT_LABELS = {
  "screen.viewed": "Screen views",
  "task.started": "Task starts",
  "task.completed": "Task completions",
  "task.abandoned": "Task drop-offs",
  "approval.decided": "Approval decisions",
  "request.committed": "Committed approvals",
  "nudge.displayed": "Nudges shown",
  "nudge.clicked": "Nudge clicks",
  "pulse.answered": "Micro-pulse answers",
  "page.viewed": "Page views",
  "user.identified": "Identifications",
};

const CONDITION_KINDS = {
  event_count: "Signal frequency",
  attribute_equals: "Profile trait",
  source_used: "Connected app",
  member_status: "Identity status",
};

let lastSegments = [];
let lastDetail = null;
let selectedId = new URLSearchParams(location.search).get("id");
let activeTab = "members";
let filterQuery = "";
let profileAttrKeys = ["locationId", "persona", "shiftCode", "grade", "language"];
let sourcesList = [];

function renderStats(segments) {
  const largest = segments.reduce((m, s) => Math.max(m, s.size), 0);
  const totalMemberships = segments.reduce((sum, s) => sum + s.size, 0);
  const latestEval = segments.reduce((m, s) => (!m || (s.evaluatedAt && s.evaluatedAt > m) ? s.evaluatedAt : m), null);
  renderKpis($("stats"), [
    { label: "Active cohorts", value: segments.length, hint: "Re-evaluated continuously", iconName: "layers" },
    { label: "Largest cohort", value: largest, hint: "Current qualifying members", iconName: "users" },
    { label: "Total memberships", value: totalMemberships, hint: "Sum across cohorts", iconName: "fingerprint" },
    { label: "Last evaluation", value: latestEval ? formatRelative(latestEval) : "—", hint: "Real-traffic cohorts", iconName: "clock" },
  ]);
  setMenuBadge("all-cohorts", segments.length);
}

function renderList(segments) {
  lastSegments = segments;
  const q = filterQuery.toLowerCase();
  const filtered = segments.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q));
  if (!filtered.length) {
    $("cohort-list").replaceChildren(el("li", "empty", segments.length ? "No cohorts match your filter." : "No cohorts yet. Create one above."));
    return;
  }
  $("cohort-list").replaceChildren(
    ...filtered.map((s) => {
      const li = el("li");
      const btn = el("button", "directory-item");
      btn.type = "button";
      if (s.id === selectedId) btn.setAttribute("aria-current", "true");
      const av = el("div", "avatar", formatNumber(s.size));
      const main = el("div", "dir-main");
      const title = el("div", "dir-title");
      title.append(el("span", "", s.name), el("span", "text-sm muted", formatRelative(s.evaluatedAt)));
      const sub = el("div", "dir-sub", s.description || s.ruleText);
      main.append(title, sub);
      btn.append(av, main);
      btn.addEventListener("click", () => select(s.id));
      li.append(btn);
      return li;
    }),
  );
}

function sourceName(id) {
  return sourcesList.find((s) => s.id === id)?.name ?? id;
}

function chipText(cond) {
  switch (cond.kind) {
    case "member_status":
      return cond.value === "known" ? "Identity: Identified" : "Identity: Anonymous";
    case "source_used":
      return `Used app: ${sourceName(cond.sourceId)}`;
    case "attribute_equals":
      return `Trait ${cond.key} = "${cond.value}"`;
    case "attribute_in":
      return `Trait ${cond.key} in [${cond.values.join(", ")}]`;
    case "attribute_days_since":
      return `${cond.key} ${cond.minDays}–${cond.maxDays}d ago`;
    case "event_count": {
      const op = cond.operator === ">=" ? "≥" : cond.operator === "<=" ? "≤" : "=";
      return `${EVENT_LABELS[cond.eventType] ?? cond.eventType} ${op} ${cond.count} in ${cond.withinDays}d`;
    }
    default:
      return JSON.stringify(cond);
  }
}

function renderRuleBox(segment) {
  const box = el("div", "rule-box");
  const conds = segment.rule?.all ?? [];
  conds.forEach((c, idx) => {
    if (idx > 0) box.append(el("span", "rule-and", "AND"));
    box.append(el("span", "rule-chip", chipText(c)));
  });
  return box;
}

function isKnownId(personId) {
  return !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(personId);
}

function peopleTable(rows, withExit) {
  if (!rows.length) {
    return el("div", "empty", withExit ? "No members have exited this cohort yet." : "No profiles currently qualify for this cohort.");
  }
  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const col of withExit ? ["Profile", "Status", "Entered", "Exited", ""] : ["Profile", "Status", "Entered", ""]) {
    hr.append(el("th", "", col));
  }
  thead.append(hr);
  const tbody = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    const known = isKnownId(row.personId);
    const idTd = el("td", "mono font-medium", known ? row.personId : `Visitor ${row.personId.slice(0, 8)}…`);
    const stTd = el("td", "nowrap");
    stTd.append(known ? pill("Identified", "green") : pill("Anonymous", "grey"));
    const inTd = el("td", "nowrap", formatRelative(row.enteredAt));
    inTd.title = formatDateTime(row.enteredAt);
    const actTd = el("td", "nowrap num");
    const link = el("a", "table-link", "Open in Profiles →");
    link.href = `/app/profiles?id=${encodeURIComponent(row.personId)}`;
    actTd.append(link);
    tr.append(idTd, stTd, inTd);
    if (withExit) {
      const exTd = el("td", "nowrap", formatRelative(row.exitedAt));
      exTd.title = formatDateTime(row.exitedAt);
      tr.append(exTd);
    }
    tr.append(actTd);
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  return wrap;
}

function redrawDetail() {
  if (!lastDetail) return;
  const { segment, members, recentExits } = lastDetail;

  const header = el("div", "detail-header");
  const identity = el("div", "detail-identity");
  const titles = el("div");
  const badges = el("div", "detail-badges");
  badges.append(
    pill(`${formatNumber(segment.size)} ${segment.size === 1 ? "person" : "people"}`, "indigo"),
    pill(`Evaluated ${formatRelative(segment.evaluatedAt)}`, "grey"),
  );
  titles.append(el("h2", "", segment.name), badges);
  if (segment.description) titles.append(el("div", "detail-meta", segment.description));
  identity.append(el("span", "avatar large", formatNumber(segment.size)), titles);

  const out = el("div", "detail-out");
  const csv = el("a", "btn secondary sm", "Download CSV");
  csv.href = `/api/segments/${encodeURIComponent(segment.id)}/members.csv`;
  const send = el("a", "btn ghost sm", "Sync to destination");
  send.href = `/app/destinations?audience=${encodeURIComponent(segment.id)}`;
  out.append(csv, send);
  header.append(identity, out);

  const ruleBody = el("div", "detail-body");
  ruleBody.style.paddingBottom = "16px";
  const ruleCard = el("div", "sub-card");
  const ruleHead = el("div", "sub-card-head");
  ruleHead.append(el("h3", "", "Qualification rule"), el("span", "text-xs muted", segment.ruleText));
  const rcBody = el("div", "sub-card-body");
  rcBody.append(renderRuleBox(segment));
  ruleCard.append(ruleHead, rcBody);
  ruleBody.append(ruleCard);

  const tabs = el("div", "detail-tabs");
  tabs.setAttribute("role", "tablist");
  for (const [id, label] of [["members", `Active members (${members.length})`], ["exits", `Recent exits (${recentExits.length})`]]) {
    const tab = el("button", "detail-tab", label);
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(activeTab === id));
    tab.addEventListener("click", () => {
      activeTab = id;
      redrawDetail();
    });
    tabs.append(tab);
  }

  const content = activeTab === "members" ? peopleTable(members, false) : peopleTable(recentExits, true);
  $("detail").replaceChildren(header, ruleBody, tabs, content);
}

async function loadDetail() {
  if (!selectedId) return;
  lastDetail = await fetchJson(`/api/segments/${encodeURIComponent(selectedId)}`);
  redrawDetail();
}

function select(id) {
  selectedId = id;
  history.replaceState(null, "", `?id=${encodeURIComponent(id)}`);
  renderList(lastSegments);
  loadDetail().catch((err) => $("detail").replaceChildren(el("div", "empty", err.message)));
}

async function refresh() {
  const { segments } = await fetchJson("/api/segments");
  renderStats(segments);
  renderList(segments);
  if (!selectedId && segments[0]) {
    selectedId = segments[0].id;
    renderList(segments);
  }
  if (selectedId) {
    await loadDetail().catch((err) => $("detail").replaceChildren(el("div", "empty", err.message)));
  } else {
    $("detail").replaceChildren(el("div", "empty", "Create a cohort to inspect qualifying members."));
  }
}

function setBuilderOpen(open) {
  $("builder-card").hidden = !open;
  if (open) $("segment-name").focus();
}

$("toggle-builder").addEventListener("click", () => setBuilderOpen($("builder-card").hidden));
$("close-builder").addEventListener("click", () => setBuilderOpen(false));
$("filter-cohorts").addEventListener("input", (e) => {
  filterQuery = e.target.value.trim();
  renderList(lastSegments);
});

function makeSelect(name, options, value) {
  const node = el("select");
  node.name = name;
  for (const [ov, label] of options) {
    const opt = el("option", "", label);
    opt.value = ov;
    if (ov === value) opt.selected = true;
    node.append(opt);
  }
  return node;
}

function numberInput(name, value, min, max) {
  const input = el("input");
  Object.assign(input, { type: "number", name, value, min, max, step: 1 });
  return input;
}

function textInput(name, placeholder, value = "") {
  const input = el("input");
  Object.assign(input, { type: "text", name, placeholder, value, maxLength: 80 });
  return input;
}

function conditionFields(kind) {
  switch (kind) {
    case "member_status":
      return [makeSelect("value", [["known", "is identified"], ["unknown", "is anonymous"]], "known")];
    case "source_used": {
      const opts = sourcesList.length ? sourcesList.map((s) => [s.id, `${s.name} (${s.kind})`]) : [["orbit-web", "orbit Web"]];
      return [el("span", "muted text-sm", "used"), makeSelect("sourceId", opts, opts[0][0])];
    }
    case "attribute_equals": {
      const keyControl = profileAttrKeys.length
        ? makeSelect("key", profileAttrKeys.map((k) => [k, k]), profileAttrKeys[0])
        : textInput("key", "attribute key");
      return [keyControl, el("span", "muted text-sm", "equals"), textInput("value", "value (e.g. plant_gurgaon)")];
    }
    default: {
      const choices = Object.entries(EVENT_LABELS);
      return [
        makeSelect("eventType", choices, choices[0]?.[0] ?? "screen.viewed"),
        makeSelect("operator", [[">=", "at least"], ["<=", "at most"], ["=", "exactly"]], ">="),
        numberInput("count", 1, 0, 1000),
        el("span", "muted text-sm", "in last"),
        numberInput("withinDays", 30, 1, 366),
        el("span", "muted text-sm", "days"),
      ];
    }
  }
}

function addCondition(kind = "event_count") {
  const item = el("li", "condition");
  const kindSelect = makeSelect("kind", Object.entries(CONDITION_KINDS), kind);
  const fields = el("span", "condition-fields");
  fields.append(...conditionFields(kind));
  kindSelect.addEventListener("change", () => fields.replaceChildren(...conditionFields(kindSelect.value)));
  const remove = el("button", "ghost sm", "Remove");
  remove.type = "button";
  remove.addEventListener("click", () => item.remove());
  item.append(kindSelect, fields, remove);
  $("conditions").append(item);
}

function readRule() {
  const all = [...$("conditions").children].map((item) => {
    const val = (name) => item.querySelector(`[name="${name}"]`).value;
    const kind = val("kind");
    if (kind === "member_status") return { kind, value: val("value") };
    if (kind === "source_used") return { kind, sourceId: val("sourceId") };
    if (kind === "attribute_equals") return { kind, key: val("key").trim(), value: val("value").trim() };
    return {
      kind: "event_count",
      eventType: val("eventType"),
      operator: val("operator"),
      count: Number(val("count")),
      withinDays: Number(val("withinDays")),
    };
  });
  return { all };
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? `HTTP ${res.status}`);
  return data;
}

function showBuilder(result, message) {
  $("builder-result").textContent = result;
  $("builder-message").textContent = message;
}

$("add-condition").addEventListener("click", () => addCondition());

$("preview").addEventListener("click", async () => {
  try {
    const p = await postJson("/api/segments/preview", { rule: readRule() });
    showBuilder(`Estimated reach: ${formatNumber(p.people)} ${p.people === 1 ? "person" : "people"}`, "");
  } catch (err) {
    showBuilder("", err.message);
  }
});

$("builder").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("segment-name").value.trim();
  if (!name) return showBuilder("", "Enter a name for this cohort.");
  try {
    const { segment } = await postJson("/api/segments", {
      name,
      description: $("segment-description").value,
      rule: readRule(),
    });
    showBuilder("", "");
    $("segment-name").value = "";
    $("segment-description").value = "";
    setBuilderOpen(false);
    await refresh();
    select(segment.id);
  } catch (err) {
    showBuilder("", err.message);
  }
});

setSidebarMenu(
  [
    {
      label: "Cohorts",
      items: [
        { id: "all-cohorts", label: "All cohorts", icon: "layers", badge: 0, active: true },
        { id: "new-cohort", label: "Create cohort", icon: "plus" },
      ],
    },
    {
      label: "Membership",
      items: [
        { id: "tab-members", label: "Active members", icon: "users" },
        { id: "tab-exits", label: "Recent exits", icon: "clock" },
      ],
    },
    {
      label: "Workspace",
      items: [{ id: "overview", label: "Overview", icon: "home", href: "/app" }],
    },
    ...GROUPS.map((g) => ({
      label: g,
      items: PRODUCTS.filter((p) => p.group === g && p.slug !== "cohorts").map((p) => ({
        id: p.slug,
        label: p.name,
        icon: p.icon,
        href: p.path,
      })),
    })),
  ],
  (menuId) => {
    setActiveMenu(menuId);
    if (menuId === "all-cohorts") {
      setBuilderOpen(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (menuId === "new-cohort") {
      setBuilderOpen(true);
      $("builder-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else if (menuId === "tab-members" || menuId === "tab-exits") {
      activeTab = menuId === "tab-members" ? "members" : "exits";
      redrawDetail();
    }
  },
);

const searchSpan = document.querySelector(".input-with-icon span");
if (searchSpan) searchSpan.append(icon("search", "icon-sm"));

Promise.all([fetchJson("/api/schemas"), fetchJson("/api/sources")])
  .then(([schemasData, sourcesData]) => {
    sourcesList = sourcesData?.sources ?? [];
    for (const s of schemasData?.schemas ?? []) {
      if (s.type === "profile.updated" && s.payloadSchema?.properties) {
        const keys = Object.keys(s.payloadSchema.properties);
        if (keys.length) profileAttrKeys = keys;
      }
      if (s.type !== "smoke.test") {
        EVENT_LABELS[s.type] = s.labelPlural ? s.labelPlural.replace(/^./, (c) => c.toUpperCase()) : typeInfo(s.type).label;
      }
    }
  })
  .catch(() => {})
  .finally(() => {
    addCondition();
    pollForever(refresh, POLL_INTERVAL_MS);
  });
