// Loops product console: lifecycle automation list, visual branching flow canvas, step editor, and EX loop templates.

import { GROUPS, PRODUCTS, setActiveMenu, setMenuBadge, setSidebarMenu } from "/app/shell.js";
import { el, fetchJson, formatDateTime, formatNumber, formatRelative, icon, pill, pollForever, renderKpis, typeInfo } from "/app/console.js";
import { buildTemplates } from "/app/loop-templates.js";

const POLL_INTERVAL_MS = 5000;
const MAX_DEPTH = 2;
const $ = (id) => document.getElementById(id);

const STATUS_TONE = { live: "green", draft: "amber", stopped: "grey" };
const KIND = {
  wait:       { label: "Wait",       icon: "clock" },
  check:      { label: "Check",      icon: "shield" },
  branch:     { label: "Split",      icon: "branch" },
  random:     { label: "A/B Split",  icon: "branch" },
  show_offer: { label: "Show nudge", icon: "sparkles" },
  message:    { label: "Send message", icon: "mail" },
};
const OUTCOME_TONE = {
  left: "red",
  completed: "green",
  "goal reached": "green",
  branched: "purple",
  "offer shown": "cyan",
  message: "blue",
  waited: "grey",
  passed: "grey",
};

const state = {
  journeys: [],
  segments: [],
  offers: [],
  schemas: [],
  selectedId: new URLSearchParams(location.search).get("id"),
  tab: "canvas",
  detail: null,
  detailJson: "",
  listJson: "",
  editing: null,
  draft: null,
};

const eventLabel = (type) => state.schemas.find((s) => s.type === type)?.labelSingular ?? typeInfo(type).label;
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

async function sendJson(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error?.message ?? `HTTP ${res.status}`);
  return answer;
}

function triggerText(j) {
  return j.triggerType === "event"
    ? `When ${eventLabel(j.triggerEventType)} occurs`
    : `When entering cohort "${j.entrySegmentName}"`;
}

function renderStats(journeys) {
  const live = journeys.filter((j) => j.status === "live").length;
  const active = journeys.reduce((n, j) => n + j.active, 0);
  const converted = journeys.reduce((n, j) => n + j.converted, 0);
  const entered = journeys.reduce((n, j) => n + j.entered, 0);
  renderKpis($("stats"), [
    { label: "Live loops", value: live, hint: `${journeys.length} total in workspace`, iconName: "journey" },
    { label: "Active participants", value: active, hint: "Currently waiting at a step", iconName: "clock" },
    { label: "Entered", value: entered, hint: "Total loop runs started", iconName: "users" },
    { label: "Goal reached", value: converted, hint: entered ? `${pct(converted, entered)}% overall conversion` : "No entries yet", iconName: "flag" },
  ]);
  setMenuBadge("all", journeys.length);
}

function renderList(journeys) {
  if (!journeys.length) {
    $("loop-list").replaceChildren(el("li", "empty", "No loops yet. Click New loop to start from a blueprint."));
    return;
  }
  $("loop-list").replaceChildren(
    ...journeys.map((j) => {
      const li = el("li");
      const btn = el("button", "directory-item");
      btn.type = "button";
      if (j.id === state.selectedId) btn.setAttribute("aria-current", "true");
      const av = el("div", "avatar", formatNumber(j.active));
      const main = el("div", "dir-main");
      const title = el("div", "dir-title");
      title.append(el("span", "", j.name), pill(j.status, STATUS_TONE[j.status] ?? "grey"));
      const sub = el("div", "dir-sub", `${triggerText(j)} · ${formatNumber(j.entered)} entered`);
      main.append(title, sub);
      btn.append(av, main);
      btn.addEventListener("click", () => select(j.id));
      li.append(btn);
      return li;
    }),
  );
}

function countBadges(node) {
  const row = el("div", "jc-counts");
  if (node.here) row.append(pill(`${formatNumber(node.here)} waiting`, "cyan"));
  if (node.leftHere) row.append(pill(`${formatNumber(node.leftHere)} exited`, "red"));
  if (node.convertedHere) row.append(pill(`${formatNumber(node.convertedHere)} converted`, "green"));
  return row;
}

function viewNode(node) {
  const kind = node.kind === "branch" && node.step.condition.test === "random" ? "random" : node.kind;
  const card = el("div", `jc-node jc-${node.kind}`);
  const head = el("div", "jc-head");
  head.append(icon(KIND[kind].icon, "icon-sm"), el("span", "jc-kind", KIND[kind].label));
  card.append(head, el("div", "jc-text", node.text), countBadges(node));
  return card;
}

function lane(title, tone, people, children) {
  const box = el("div", "jc-lane");
  const head = el("div", "jc-lane-head");
  head.append(pill(title, tone), el("span", "text-xs muted", `${formatNumber(people)} took path`));
  box.append(head, children);
  return box;
}

function endMarker(text) {
  const end = el("div", "jc-end");
  end.append(el("span", "", text));
  return end;
}

function viewList(nodes, finishedHere) {
  const list = el("div", "jc-list");
  for (const node of nodes) {
    list.append(el("div", "jc-line"));
    if (node.kind === "branch") {
      list.append(viewNode(node));
      const random = node.step.condition.test === "random";
      const lanes = el("div", "jc-lanes");
      lanes.append(
        lane(random ? `Path A · ${node.step.condition.percent}%` : "Yes", "green", node.tookYes, viewList(node.yes, node.yesFinished)),
        lane(random ? `Path B · ${100 - node.step.condition.percent}%` : "No", "red", node.tookNo, viewList(node.no, node.noFinished)),
      );
      list.append(lanes);
      return list;
    }
    list.append(viewNode(node));
  }
  list.append(el("div", "jc-line"), endMarker(`End · ${formatNumber(finishedHere ?? 0)} finished`));
  return list;
}

function viewCanvas(found) {
  const { journey, totals } = found;
  const canvas = el("div", "jc");
  const start = el("div", "jc-node jc-trigger");
  const head = el("div", "jc-head");
  head.append(icon("play", "icon-sm"), el("span", "jc-kind", "Trigger"));
  const counts = el("div", "jc-counts");
  counts.append(pill(`${formatNumber(totals.entered)} entered`, "grey"));
  start.append(head, el("div", "jc-text", triggerText(journey)), counts);
  canvas.append(start);
  if (journey.goalEventType) {
    const goal = el("div", "jc-goal");
    goal.append(
      icon("flag", "icon-sm"),
      el("span", "", `Goal: ${eventLabel(journey.goalEventType)} · ${formatNumber(totals.converted)} reached (${pct(totals.converted, totals.entered)}%)`),
    );
    canvas.append(goal);
  }
  canvas.append(viewList(found.tree, found.endFinished));
  return canvas;
}

function actionButton(label, className, iconName, handler) {
  const btn = el("button", className);
  btn.type = "button";
  if (iconName) btn.append(icon(iconName, "icon-sm"));
  btn.append(el("span", "", label));
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await handler();
    } catch (err) {
      const msg = $("detail-message");
      if (msg) msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}

function buildActions(journey) {
  const row = el("div", "page-actions");
  const base = `/api/journeys/${journey.id}`;
  const reload = async () => {
    state.detailJson = "";
    state.listJson = "";
    await refresh();
  };
  if (journey.status === "draft") {
    row.append(
      actionButton("Edit", "secondary sm", "edit", async () => openEditor(journey)),
      actionButton("Publish", "primary sm", "play", async () => {
        await sendJson("POST", `${base}/publish`);
        await reload();
      }),
    );
  } else {
    row.append(
      actionButton(journey.status === "live" ? "Duplicate to edit" : "Duplicate", "secondary sm", "copy", async () => {
        const { journey: copy } = await sendJson("POST", `${base}/duplicate`, {});
        state.selectedId = copy.id;
        await reload();
        openEditor(copy);
      }),
    );
  }
  if (journey.status === "live") {
    row.append(
      actionButton("Stop", "danger-outline sm", "stop", async () => {
        await sendJson("POST", `${base}/stop`);
        await reload();
      }),
    );
  } else {
    let armed = false;
    const remove = actionButton("Delete", "ghost sm", "trash", async () => {
      if (!armed) {
        armed = true;
        remove.lastChild.textContent = "Confirm delete";
        setTimeout(() => {
          armed = false;
          remove.lastChild.textContent = "Delete";
        }, 4000);
        return;
      }
      await sendJson("DELETE", base);
      state.selectedId = null;
      history.replaceState(null, "", location.pathname);
      await reload();
    });
    row.append(remove);
  }
  return row;
}

function shortPerson(id) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id) ? `${id.slice(0, 8)}…` : id;
}

function stepWhere(key) {
  if (!key) return "";
  return key
    .split("/")
    .map((p, i) => (i % 2 === 0 ? `step ${Number(p) + 1}` : p))
    .join(" › ")
    .replace(/^s/, "S");
}

function activityTable(rows) {
  if (!rows.length) return el("div", "empty", "No activity yet. Participants enter after publishing when the trigger occurs.");
  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const name of ["When", "Person", "Step", "Outcome"]) hr.append(el("th", "", name));
  thead.append(hr);
  const tbody = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    const when = el("td", "nowrap", formatRelative(row.at));
    when.title = formatDateTime(row.at);
    const who = el("td", "nowrap");
    const link = el("a", "table-link mono", shortPerson(row.personId));
    link.href = `/app/profiles?id=${encodeURIComponent(row.personId)}`;
    who.append(link);
    const what = el("td");
    what.append(pill(row.outcome, OUTCOME_TONE[row.outcome] ?? "blue"), " ", el("span", "text-sm", row.detail));
    tr.append(when, who, el("td", "nowrap text-sm", stepWhere(row.stepKey)), what);
    tbody.append(tr);
  }
  table.append(thead, tbody);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  return wrap;
}

function redrawDetail() {
  const found = state.detail;
  if (!found) return;
  const { journey, totals } = found;

  const header = el("div", "detail-header");
  const identity = el("div", "detail-identity");
  const titles = el("div");
  const badges = el("div", "detail-badges");
  badges.append(pill(journey.status, STATUS_TONE[journey.status] ?? "grey"));
  const when = journey.status === "live"
    ? `Live since ${formatDateTime(journey.publishedAt)}`
    : journey.status === "stopped"
      ? `Stopped ${formatDateTime(journey.stoppedAt)}`
      : "Draft: publish to activate enrollment";
  titles.append(el("h2", "", journey.name), badges, el("div", "detail-meta", journey.description ? `${journey.description} · ${when}` : when));
  identity.append(titles);
  header.append(identity, buildActions(journey));

  const numbers = el("div", "mini-stats jx-numbers");
  const stat = (label, value) => {
    const b = el("div", "mini-stat");
    b.append(el("strong", "", value), el("span", "", label));
    return b;
  };
  numbers.append(
    stat("entered", formatNumber(totals.entered)),
    stat("in loop", formatNumber(totals.active)),
    stat("goal reached", journey.goalEventType ? `${formatNumber(totals.converted)} (${pct(totals.converted, totals.entered)}%)` : "no goal"),
    stat("completed", formatNumber(totals.completed)),
    stat("exited", formatNumber(totals.exited)),
  );

  const tabs = el("div", "detail-tabs");
  tabs.setAttribute("role", "tablist");
  for (const [id, label] of [["canvas", "Flow canvas"], ["activity", `Activity (${found.activity.length})`]]) {
    const tab = el("button", "detail-tab", label);
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(state.tab === id));
    tab.addEventListener("click", () => {
      state.tab = id;
      redrawDetail();
    });
    tabs.append(tab);
  }

  const msg = el("p", "form-message", "");
  msg.id = "detail-message";
  const body = el("div", "detail-body");
  body.append(msg, state.tab === "canvas" ? viewCanvas(found) : activityTable(found.activity));
  $("detail").replaceChildren(header, numbers, tabs, body);
}

async function loadDetail() {
  if (!state.selectedId) return;
  const data = await fetchJson(`/api/journeys/${encodeURIComponent(state.selectedId)}`);
  const snap = JSON.stringify(data);
  if (snap === state.detailJson) return;
  state.detailJson = snap;
  state.detail = data;
  redrawDetail();
}

function select(id) {
  state.selectedId = id;
  state.detailJson = "";
  history.replaceState(null, "", `?id=${encodeURIComponent(id)}`);
  renderList(state.journeys);
  loadDetail().catch((err) => $("detail").replaceChildren(el("div", "empty", err.message)));
}

async function refresh() {
  const { journeys } = await fetchJson("/api/journeys");
  state.journeys = journeys;
  const snap = JSON.stringify(journeys);
  if (snap !== state.listJson) {
    state.listJson = snap;
    renderStats(journeys);
    renderList(journeys);
  }
  if (state.selectedId && !journeys.some((j) => j.id === state.selectedId)) state.selectedId = null;
  if (!state.selectedId && journeys[0]) {
    state.selectedId = journeys[0].id;
    renderList(journeys);
  }
  if (!state.selectedId) {
    $("detail").replaceChildren(el("div", "empty", "No loops yet. Click New loop to start from a blueprint."));
    return;
  }
  await loadDetail().catch((err) => $("detail").replaceChildren(el("div", "empty", err.message)));
}

// Editor primitives
function select_(options, value, onChange) {
  const node = el("select");
  for (const [v, label] of options) {
    const opt = el("option", "", label);
    opt.value = v;
    node.append(opt);
  }
  node.value = value ?? "";
  node.addEventListener("change", () => onChange(node.value));
  return node;
}

function number_(value, min, max, onInput) {
  const node = el("input");
  node.type = "number";
  node.min = String(min);
  node.max = String(max);
  node.value = String(value);
  node.addEventListener("input", () => onInput(Number(node.value)));
  return node;
}

function text_(value, max, onInput) {
  const node = el("input");
  node.type = "text";
  node.maxLength = max;
  node.value = value ?? "";
  node.addEventListener("input", () => onInput(node.value));
  return node;
}

const eventOptions = () => state.schemas.map((s) => [s.type, s.labelSingular]);
const segmentOptions = () => state.segments.map((s) => [s.id, s.name]);
const offerOptions = () => state.offers.map((o) => [o.id, `${o.name} (${o.placement})`]);

function newStep(kind) {
  switch (kind) {
    case "wait": return { kind: "wait", amount: 1, unit: "days" };
    case "message": return { kind: "message", channel: "in_app", subject: "" };
    case "show_offer": return { kind: "show_offer", offerId: state.offers[0]?.id ?? "", days: 3 };
    case "check": return { kind: "check", test: "is_member", expect: true };
    case "branch": return { kind: "branch", condition: { test: "is_member" }, yes: [], no: [] };
    case "random": return { kind: "branch", condition: { test: "random", percent: 50 }, yes: [], no: [] };
  }
  return null;
}

function listAt(path) {
  let list = state.draft.steps;
  for (let i = 0; i < path.length; i += 2) list = list[path[i]][path[i + 1]];
  return list;
}

const rerender = () => renderEditor();

function conditionFields(target, withRandom) {
  const tests = [
    ["is_member", "they are identified"],
    ["in_audience", "they are in a cohort"],
    ["did_event", "they triggered a signal"],
  ];
  if (withRandom) tests.push(["random", "random A/B split"]);
  const fields = [
    select_(tests, target.test, (test) => {
      for (const k of ["segmentId", "eventType", "percent"]) delete target[k];
      target.test = test;
      if (test === "in_audience") target.segmentId = state.segments[0]?.id ?? "";
      if (test === "did_event") target.eventType = state.schemas[0]?.type ?? "";
      if (test === "random") target.percent = 50;
      rerender();
    }),
  ];
  if (target.test === "in_audience") fields.push(select_(segmentOptions(), target.segmentId, (v) => { target.segmentId = v; }));
  if (target.test === "did_event") fields.push(select_(eventOptions(), target.eventType, (v) => { target.eventType = v; }));
  if (target.test === "random") {
    const wrap = el("span", "jx-inline");
    wrap.append(number_(target.percent, 1, 99, (v) => { target.percent = v; }), el("span", "text-sm muted", "% Path A"));
    fields.push(wrap);
  }
  return fields;
}

function stepFields(step) {
  const fields = el("div", "jx-fields");
  if (step.kind === "wait") {
    fields.append(
      number_(step.amount, 1, 1000, (v) => { step.amount = v; }),
      select_([["seconds", "seconds"], ["minutes", "minutes"], ["hours", "hours"], ["days", "days"]], step.unit, (v) => { step.unit = v; }),
    );
  } else if (step.kind === "message") {
    const subject = text_(step.subject, 120, (v) => { step.subject = v; });
    subject.placeholder = "Notification headline / subject";
    fields.append(
      select_([["in_app", "In-app"], ["push", "Push"], ["email", "Email"], ["sms", "SMS"]], step.channel, (v) => { step.channel = v; }),
      subject,
    );
  } else if (step.kind === "show_offer") {
    const days = el("span", "jx-inline");
    days.append(el("span", "text-sm muted", "for"), number_(step.days, 1, 90, (v) => { step.days = v; }), el("span", "text-sm muted", "days"));
    fields.append(
      state.offers.length ? select_(offerOptions(), step.offerId, (v) => { step.offerId = v; }) : el("span", "text-sm muted", "Create a nudge in Nudges first."),
      days,
    );
  } else if (step.kind === "check") {
    fields.append(select_([["true", "Continue if"], ["false", "Continue if NOT"]], String(step.expect), (v) => { step.expect = v === "true"; }), ...conditionFields(step, false));
  } else if (step.kind === "branch") {
    if (step.condition.test !== "random") fields.append(el("span", "text-sm muted", "If"));
    fields.append(...conditionFields(step.condition, true));
  }
  return fields;
}

function addButton(path, index, depth) {
  const wrap = el("div", "jx-add");
  const plus = el("button", "jx-plus");
  plus.type = "button";
  plus.setAttribute("aria-label", "Add step");
  plus.setAttribute("aria-expanded", "false");
  plus.append(icon("plus", "icon-sm"));
  const menu = el("div", "jx-menu");
  menu.hidden = true;
  for (const [kind, info] of Object.entries(KIND)) {
    if ((kind === "branch" || kind === "random") && depth >= MAX_DEPTH) continue;
    const opt = el("button", "jx-menu-item");
    opt.type = "button";
    opt.append(icon(info.icon, "icon-sm"), el("span", "", info.label));
    opt.addEventListener("click", () => {
      listAt(path).splice(index, 0, newStep(kind));
      rerender();
    });
    menu.append(opt);
  }
  plus.addEventListener("click", () => {
    menu.hidden = !menu.hidden;
    plus.setAttribute("aria-expanded", String(!menu.hidden));
  });
  wrap.append(plus, menu);
  return wrap;
}

function editNode(step, path, index) {
  const kind = step.kind === "branch" && step.condition.test === "random" ? "random" : step.kind;
  const card = el("div", `jc-node jc-${step.kind} is-editing`);
  const head = el("div", "jc-head");
  const remove = el("button", "ghost sm jx-remove", "Remove");
  remove.type = "button";
  remove.addEventListener("click", () => {
    listAt(path).splice(index, 1);
    rerender();
  });
  head.append(icon(KIND[kind].icon, "icon-sm"), el("span", "jc-kind", KIND[kind].label), remove);
  card.append(head, stepFields(step));
  return card;
}

function editList(path, depth) {
  const steps = listAt(path);
  const list = el("div", "jc-list");
  steps.forEach((step, i) => {
    list.append(el("div", "jc-line"), addButton(path, i, depth), el("div", "jc-line"), editNode(step, path, i));
    if (step.kind === "branch") {
      const random = step.condition.test === "random";
      const lanes = el("div", "jc-lanes");
      const laneBox = (side, title, tone) => {
        const box = el("div", "jc-lane");
        const head = el("div", "jc-lane-head");
        head.append(pill(title, tone));
        box.append(head, editList([...path, i, side], depth + 1));
        return box;
      };
      lanes.append(laneBox("yes", random ? "Path A" : "Yes", "green"), laneBox("no", random ? "Path B" : "No", "red"));
      list.append(lanes);
    }
  });
  if (steps.at(-1)?.kind !== "branch") list.append(el("div", "jc-line"), addButton(path, steps.length, depth), el("div", "jc-line"), endMarker("End"));
  return list;
}

function renderEditor() {
  $("edit-canvas").replaceChildren(editList([], 0));
}

function fillTriggerSelect() {
  const type = $("j-trigger-type").value;
  $("j-trigger-label").firstChild.textContent = type === "event" ? "Signal " : "Cohort ";
  const options = type === "event" ? eventOptions() : segmentOptions();
  const value = type === "event" ? state.draft.triggerEventType : state.draft.entrySegmentId;
  const node = $("j-trigger");
  node.replaceChildren(...options.map(([v, label]) => {
    const opt = el("option", "", label);
    opt.value = v;
    return opt;
  }));
  if (value) node.value = value;
}

function loadDraft(draft) {
  state.draft = structuredClone(draft);
  $("j-name").value = draft.name ?? "";
  $("j-description").value = draft.description ?? "";
  $("j-trigger-type").value = draft.triggerType ?? "event";
  fillTriggerSelect();
  $("j-goal").value = draft.goalEventType ?? "";
  $("editor-message").textContent = "";
  renderEditor();
}

function renderTemplates() {
  const templates = buildTemplates({ schemas: state.schemas, segments: state.segments, offers: state.offers });
  const items = [el("span", "text-sm font-semibold", "Blueprints:")];
  const blank = el("button", "secondary sm", "Blank loop");
  blank.type = "button";
  blank.addEventListener("click", () => loadDraft({ name: "", description: "", triggerType: "event", triggerEventType: state.schemas[0]?.type, goalEventType: null, steps: [{ kind: "message", channel: "in_app", subject: "" }] }));
  items.push(blank);
  for (const t of templates) {
    const btn = el("button", "secondary sm", t.name);
    btn.type = "button";
    btn.title = t.description;
    btn.addEventListener("click", () => loadDraft(t.draft));
    items.push(btn);
  }
  $("templates").replaceChildren(...items);
}

async function loadReferences() {
  const [segments, offers, schemas] = await Promise.all([fetchJson("/api/segments"), fetchJson("/api/offers"), fetchJson("/api/schemas")]);
  state.segments = segments.segments;
  state.offers = offers.offers;
  state.schemas = schemas.schemas.filter((s) => s.type !== "smoke.test");
  const none = el("option", "", "No goal");
  none.value = "";
  $("j-goal").replaceChildren(none, ...eventOptions().map(([v, label]) => {
    const opt = el("option", "", label);
    opt.value = v;
    return opt;
  }));
}

async function openEditor(journey = null) {
  await loadReferences();
  state.editing = journey;
  $("editor-h").textContent = journey ? `Edit "${journey.name}"` : "New loop";
  $("templates").hidden = Boolean(journey);
  if (journey) {
    loadDraft({
      name: journey.name,
      description: journey.description,
      triggerType: journey.triggerType,
      triggerEventType: journey.triggerEventType,
      entrySegmentId: journey.entrySegmentId,
      goalEventType: journey.goalEventType,
      steps: journey.steps,
    });
  } else {
    renderTemplates();
    const templates = buildTemplates({ schemas: state.schemas, segments: state.segments, offers: state.offers });
    loadDraft(templates[0]?.draft ?? { name: "", triggerType: "event", triggerEventType: state.schemas[0]?.type, goalEventType: null, steps: [] });
  }
  $("editor").hidden = false;
  $("editor").scrollIntoView({ behavior: "smooth", block: "start" });
}

function draftBody() {
  const triggerType = $("j-trigger-type").value;
  return {
    name: $("j-name").value.trim(),
    description: $("j-description").value.trim(),
    triggerType,
    entrySegmentId: triggerType === "audience" ? $("j-trigger").value : null,
    triggerEventType: triggerType === "event" ? $("j-trigger").value : null,
    goalEventType: $("j-goal").value || null,
    steps: state.draft.steps,
  };
}

function draftProblem(body) {
  if (!body.name) return "Name the loop.";
  if (!body.steps.length) return "Add at least one step.";
  let problem = "";
  const walk = (steps) => {
    for (const step of steps) {
      if (step.kind === "message" && !step.subject.trim()) problem ||= "Every message step needs a subject/headline.";
      if (step.kind === "show_offer" && !step.offerId) problem ||= "Select a nudge for every 'Show nudge' step.";
      if (step.kind === "branch") {
        walk(step.yes);
        walk(step.no);
      }
    }
  };
  walk(body.steps);
  if (problem) return problem;
  if (body.goalEventType && body.goalEventType === body.triggerEventType) return "Goal signal cannot equal trigger signal.";
  return "";
}

async function save(publish) {
  const body = draftBody();
  const prob = draftProblem(body);
  const msg = $("editor-message");
  if (prob) {
    msg.textContent = prob;
    return;
  }
  msg.textContent = "";
  for (const id of ["save-draft", "save-publish"]) $(id).disabled = true;
  try {
    const saved = state.editing
      ? await sendJson("PUT", `/api/journeys/${state.editing.id}`, body)
      : await sendJson("POST", "/api/journeys", body);
    if (publish) await sendJson("POST", `/api/journeys/${saved.journey.id}/publish`);
    $("editor").hidden = true;
    state.selectedId = saved.journey.id;
    history.replaceState(null, "", `?id=${encodeURIComponent(saved.journey.id)}`);
    state.detailJson = "";
    state.listJson = "";
    await refresh();
  } catch (err) {
    msg.textContent = err.message;
  } finally {
    for (const id of ["save-draft", "save-publish"]) $(id).disabled = false;
  }
}

$("j-trigger-type").addEventListener("change", () => {
  state.draft.triggerType = $("j-trigger-type").value;
  fillTriggerSelect();
});
$("save-draft").addEventListener("click", () => save(false));
$("save-publish").addEventListener("click", () => save(true));
$("editor-close").addEventListener("click", () => { $("editor").hidden = true; });
$("new-loop").addEventListener("click", () => openEditor(null));

setSidebarMenu(
  [
    {
      label: "Loops",
      items: [
        { id: "all", label: "All loops", icon: "journey", badge: 0, active: true },
        { id: "new", label: "New loop", icon: "plus" },
      ],
    },
    {
      label: "Workspace",
      items: [{ id: "overview", label: "Overview", icon: "home", href: "/app" }],
    },
    ...GROUPS.map((g) => ({
      label: g,
      items: PRODUCTS.filter((p) => p.group === g && p.slug !== "loops").map((p) => ({
        id: p.slug,
        label: p.name,
        icon: p.icon,
        href: p.path,
      })),
    })),
  ],
  (id) => {
    setActiveMenu(id);
    if (id === "new") openEditor(null);
    else $("loop-list").scrollIntoView({ behavior: "smooth", block: "start" });
  },
);

loadReferences().catch(() => {}).finally(() => pollForever(refresh, POLL_INTERVAL_MS));
