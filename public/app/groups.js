// Groups: the rules that decide who an action is for. Shows a size, never the people.

import {
  el,
  emptyState,
  fetchJson,
  formatNumber,
  formatRelative,
  icon,
  pill,
  pollForever,
  typeInfo,
} from "/app/console.js";
import { card, rankedBars } from "/app/charts.js";

const POLL_INTERVAL_MS = 5000;
const $ = (id) => document.getElementById(id);
// The server blanks sizes of 1 to 9.
const sizeText = (s) => (s.tooSmall ? "<10" : formatNumber(s.size));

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
  event_count: "Something they did",
  attribute_equals: "A fact about them",
  source_used: "An app they use",
  member_status: "Whether they signed in",
};

let lastSegments = [];
let lastDetail = null;
let selectedId = new URLSearchParams(location.search).get("id");
let filterQuery = "";
let profileAttrKeys = ["locationId", "persona", "shiftCode", "grade", "language"];
let sourcesList = [];

// Every cohort against the whole workforce.
let drawn = "";
async function drawCharts(segments) {
  const shape = JSON.stringify(segments.map((s) => [s.id, s.size, s.name]));
  if (shape === drawn) return;
  drawn = shape;
  const { profiles } = await fetchJson("/api/summary").catch(() => ({}));
  const open = segments.filter((s) => !s.tooSmall && s.size).sort((a, b) => b.size - a.size);
  if (!open.length || !profiles) return $("charts").replaceChildren();
  $("charts").replaceChildren(card("Share of everyone", `${formatNumber(profiles)} people`, rankedBars(open.map((s) => ({ name: s.name, value: s.size, text: `${Math.round((100 * s.size) / profiles)}%`, href: `/app/groups?id=${s.id}`, tip: [s.name, `${formatNumber(s.size)} people`, s.ruleText] })), { most: profiles })));
}

function renderList(segments) {
  lastSegments = segments;
  drawCharts(segments);
  const q = filterQuery.toLowerCase();
  const filtered = segments.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q));
  if (!filtered.length) {
    $("cohort-list").replaceChildren(el("li", "empty", segments.length ? "No audiences match." : "No audiences yet."));
    return;
  }
  $("cohort-list").replaceChildren(
    ...filtered.map((s) => {
      const li = el("li");
      const btn = el("button", "directory-item");
      btn.type = "button";
      if (s.id === selectedId) btn.setAttribute("aria-current", "true");
      const av = el("div", "avatar", sizeText(s));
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

function redrawDetail() {
  if (!lastDetail) return;
  const { segment } = lastDetail;

  const header = el("div", "detail-header");
  const identity = el("div", "detail-identity");
  const titles = el("div");
  const badges = el("div", "detail-badges");
  badges.append(
    pill(`${sizeText(segment)} people`, "indigo"),
    pill(`Evaluated ${formatRelative(segment.evaluatedAt)}`, "grey"),
  );
  titles.append(el("h2", "", segment.name), badges);
  if (segment.description) titles.append(el("div", "detail-meta", segment.description));
  identity.append(titles);

  const out = el("div", "detail-out");
  const send = el("a", "btn secondary sm", "Send to another system");
  send.href = `/app/destinations?audience=${encodeURIComponent(segment.id)}`;
  out.append(send);
  header.append(identity, out);

  const ruleBody = el("div", "detail-body");
  ruleBody.style.paddingBottom = "16px";
  const ruleCard = el("div", "sub-card");
  const ruleHead = el("div", "sub-card-head");
  ruleHead.append(el("h3", "", "Who is in it"), el("span", "text-xs muted", segment.ruleText));
  const rcBody = el("div", "sub-card-body");
  rcBody.append(renderRuleBox(segment));
  ruleCard.append(ruleHead, rcBody);
  ruleBody.append(ruleCard);

  const use = el("p", "card-note", "Used by personalization and journeys. Everyone in it is counted, and nobody is listed.");
  $("detail").replaceChildren(header, ruleBody, use);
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
  loadDetail().catch((err) => $("detail").replaceChildren(emptyState("alert", "This couldn't be loaded", err.message)));
}

async function refresh() {
  const { segments } = await fetchJson("/api/segments");
  renderList(segments);
  if (!selectedId && segments[0]) {
    selectedId = segments[0].id;
    renderList(segments);
  }
  if (selectedId) {
    await loadDetail().catch((err) => $("detail").replaceChildren(emptyState("alert", "This couldn't be loaded", err.message)));
  } else {
    $("detail").replaceChildren(emptyState("users", "No audiences yet", "An audience is a group of people who match a rule, such as everyone at one plant.", { label: "New audience", onClick: () => $("toggle-builder").click() }));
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
      return [keyControl, el("span", "muted text-sm", "equals"), textInput("value", "value, e.g. GGN-PLANT")];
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
    showBuilder(p.tooSmall ? "Fewer than 10 people. The exact number stays hidden." : `${formatNumber(p.people)} people fit right now`, "");
  } catch (err) {
    showBuilder("", err.message);
  }
});

$("builder").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("segment-name").value.trim();
  if (!name) return showBuilder("", "Give the group a name.");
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
