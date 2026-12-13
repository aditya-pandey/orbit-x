// Method: the journeys, the tasks in each and what each task promises, made
// editable in the console. Like Adobe Analytics' report suite settings, but
// every change is a new numbered version with a note, never a silent edit,
// and any earlier version can be made live again.
//
// How it works:
//   - Edits go into a draft kept on this browser (localStorage, per
//     workspace), so a half-done change survives a reload.
//   - "Review and publish" lists every change and asks why. The server picks
//     the next number (2.0 → 2.1) and refuses if someone else published in
//     the meantime, so nobody quietly undoes anyone (src/ex/method.ts).
//   - Tasks that apps already send but no journey lists are shown first, with
//     a one-step way to add them (GET /api/ex/unmapped).
//   - Only workspace owners may publish; everyone else sees it read-only.

import { el, fetchJson, formatDateTime, formatNumber, formatRelative, icon, pill } from "/app/console.js";
import { aside, hint } from "/app/ex.js";
import { card } from "/app/charts.js";
import { blank } from "/app/filters.js";

const $ = (id) => document.getElementById(id);
const PROMISES = [
  { key: "steps", name: "Steps", unit: "", step: "1", about: "Most taps or screens to finish" },
  { key: "minutes", name: "Time on task", unit: "min", step: "0.5", about: "Most minutes of the person's own time" },
  { key: "hours", name: "Turnaround", unit: "h", step: "1", about: "Most hours until the request is done, for tasks someone else approves" },
  { key: "switches", name: "App switches", unit: "", step: "1", about: "Most times the person leaves for another app" },
];
const BASIS = [["proposed", "Proposed"], ["baseline", "Baseline"], ["concept", "Concept"]];
const BASIS_ABOUT = "Proposed: a starting promise. Baseline: agreed with the task owner after twelve weeks of data. Concept: an idea, not agreed yet.";
const TASK_KEY = /^[a-z0-9][a-z0-9_.-]{0,79}$/;
const PROMISE_MAX = { steps: 200, minutes: 480, hours: 2160, switches: 20 };

const state = { live: null, versions: [], canEdit: false, unmapped: [], days: 28, draft: null, base: null, space: "", open: new Set(), fresh: new Set(), reviewing: false, note: "", stale: null };
const draftKey = () => `orbit-method-draft:${state.space}`;
const tasksOf = (m) => m.journeys.flatMap((j) => j.transactions.map((t) => ({ ...t, journey: j.id })));

// ---------- The draft ----------

function saveDraft() {
  const changes = diff(state.live, state.draft);
  try {
    if (changes.length) localStorage.setItem(draftKey(), JSON.stringify({ base: state.base, method: state.draft }));
    else localStorage.removeItem(draftKey());
  } catch {}
  drawBar();
}
function loadDraft() {
  try {
    const kept = JSON.parse(localStorage.getItem(draftKey()));
    if (kept?.method?.journeys) return kept;
  } catch {}
  return null;
}
function discard() {
  try { localStorage.removeItem(draftKey()); } catch {}
  state.draft = structuredClone(state.live);
  state.base = state.live.version;
  state.fresh.clear();
  state.reviewing = false;
  draw();
}

// Every difference between the live method and the draft, in words.
function diff(live, draft) {
  if (!live || !draft) return [];
  const out = [];
  const say = (text) => out.push(text);
  if (live.floor !== draft.floor) say(`Floor for critical journeys: ${live.floor}% → ${draft.floor}%`);
  if (live.retryHours !== draft.retryHours) say(`Same moment if tried again within: ${live.retryHours} h → ${draft.retryHours} h`);
  if (live.status !== draft.status) say(`Status: ${live.status} → ${draft.status}`);
  const before = new Map(live.journeys.map((j) => [j.id, j]));
  const after = new Map(draft.journeys.map((j) => [j.id, j]));
  for (const j of draft.journeys) {
    const was = before.get(j.id);
    if (!was) { say(`New journey: ${j.name || j.id}`); continue; }
    if (was.name !== j.name) say(`Journey renamed: ${was.name} → ${j.name}`);
    if (was.goal !== j.goal) say(`${j.name}: goal changed`);
    if (was.systems !== j.systems) say(`${j.name}: systems changed`);
    if (was.critical !== j.critical) say(`${j.name}: ${j.critical ? "now critical" : "no longer critical"}`);
  }
  for (const j of live.journeys) if (!after.has(j.id)) say(`Journey removed: ${j.name}`);
  const oldTasks = new Map(tasksOf(live).map((t) => [t.task, t]));
  const newTasks = new Map(tasksOf(draft).map((t) => [t.task, t]));
  const journeyName = (id) => (after.get(id) ?? before.get(id))?.name ?? id;
  for (const t of newTasks.values()) {
    const was = oldTasks.get(t.task);
    if (!was) { say(`New task: ${t.name || t.task} in ${journeyName(t.journey)}`); continue; }
    if (was.journey !== t.journey) say(`${t.name}: moved from ${journeyName(was.journey)} to ${journeyName(t.journey)}`);
    if (was.name !== t.name) say(`Task renamed: ${was.name} → ${t.name}`);
    if (was.system !== t.system) say(`${t.name}: system ${was.system || "none"} → ${t.system || "none"}`);
    if (was.basis !== t.basis) say(`${t.name}: basis ${was.basis} → ${t.basis}`);
    for (const p of PROMISES) {
      const a = was.promise[p.key], b = t.promise[p.key];
      if (a !== b) say(`${t.name}: ${p.name.toLowerCase()} ${show(a, p)} → ${show(b, p)}`);
    }
  }
  for (const t of oldTasks.values()) if (!newTasks.has(t.task)) say(`Task removed: ${t.name}`);
  return out;
}
const show = (v, p) => (v === undefined ? "not checked" : `${v}${p.unit ? ` ${p.unit}` : ""}`);

// The same rules the server applies, so mistakes show before publishing.
function problems(m) {
  const out = [];
  const seen = new Set();
  for (const j of m.journeys) {
    if (!j.name.trim()) out.push(`A journey (${j.id}) needs a name`);
    for (const t of j.transactions) {
      if (!TASK_KEY.test(t.task)) out.push(`“${t.task || "(empty)"}” isn't a task key: lower case letters, digits and _ . - only`);
      else if (seen.has(t.task)) out.push(`${t.task} is in the method twice`);
      seen.add(t.task);
      if (!t.name.trim()) out.push(`${t.task || "A new task"} needs a name`);
      for (const p of PROMISES) if (t.promise[p.key] > PROMISE_MAX[p.key]) out.push(`${t.name || t.task}: ${p.name.toLowerCase()} over ${PROMISE_MAX[p.key]} looks like a slip`);
    }
  }
  if (!(m.floor > 0 && m.floor < 100)) out.push("The floor must be between 1 and 99%");
  if (!(m.retryHours > 0 && m.retryHours <= 72)) out.push("Tried again within must be between 1 and 72 hours");
  return out;
}

// ---------- Small pieces ----------

let fields = 0;
function field(name, control, { about, wide } = {}) {
  // Hover or focus the "i" for what the field means.
  const box = el("div", `mf${wide ? " is-wide" : ""}`);
  const label = el("label", "mf-name", about ? "" : name);
  if (about) label.append(aside(name, [name, about]));
  const id = `mf-${++fields}`;
  control.id = id;
  label.htmlFor = id;
  box.append(label, control);
  return box;
}
function text(value, onInput, { placeholder = "", max = 80, mono = false } = {}) {
  const input = el("input", mono ? "mono" : "");
  input.type = "text";
  input.value = value ?? "";
  input.maxLength = max;
  input.placeholder = placeholder;
  input.disabled = !state.canEdit;
  input.addEventListener("input", () => { onInput(input.value); saveDraft(); });
  return input;
}
function number(value, onInput, { step = "1", min = 0, max, placeholder = "" } = {}) {
  const input = el("input");
  input.type = "number";
  input.inputMode = "decimal";
  input.min = String(min);
  if (max) input.max = String(max);
  input.step = step;
  input.value = value ?? "";
  input.placeholder = placeholder;
  input.disabled = !state.canEdit;
  input.addEventListener("input", () => { onInput(input.value === "" ? undefined : Number(input.value)); saveDraft(); });
  return input;
}
// A <select> is upgraded to orbit's own dropdown by controls.js.
function choose(options, value, onChange, label) {
  const select = el("select");
  select.setAttribute("aria-label", label);
  for (const [v, name] of options) select.append(Object.assign(el("option", "", name), { value: v }));
  select.value = value;
  select.disabled = !state.canEdit;
  select.addEventListener("change", () => onChange(select.value));
  return select;
}
function button(label, className, onClick, iconName) {
  const b = el("button", className);
  b.type = "button";
  if (iconName) b.append(icon(iconName));
  b.append(label);
  b.addEventListener("click", onClick);
  return b;
}
const slug = (name, taken) => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 36) || "journey";
  let id = /^[a-z0-9]/.test(base) ? base : `j_${base}`;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
};
function focusTask(task) {
  requestAnimationFrame(() => {
    const row = document.querySelector(`[data-task="${CSS.escape(task)}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.querySelector("input:not([disabled])")?.focus({ preventScroll: true });
  });
}

// ---------- Tasks arriving that no journey lists ----------

function unmappedCard() {
  const inDraft = new Set(tasksOf(state.draft).map((t) => t.task));
  const rows = state.unmapped.filter((t) => !inDraft.has(t.task));
  const box = card("Arriving but not in any journey", `Last ${state.days} days`);
  box.id = "unmapped";
  if (!rows.length) {
    box.append(el("p", "quiet-note", state.unmapped.length
      ? "All of them are in your draft. Publish it and they start counting in Flow."
      : `Every task apps sent in the last ${state.days} days is in a journey.`));
    return box;
  }
  box.append(el("p", "quiet-note", "Apps send these, and they are stored, but they count in no score until a journey lists them. Add each to the journey it belongs to, then publish."));
  const table = el("table", "data method-unmapped");
  const head = el("tr");
  for (const name of ["Task key", "Sent by", "Tries", "People", "Last seen", ""]) head.append(el("th", name === "Tries" || name === "People" ? "num" : "", name));
  table.append(el("thead"), el("tbody"));
  table.tHead.append(head);
  for (const t of rows) {
    const tr = el("tr");
    const key = el("th", "");
    key.scope = "row";
    key.append(el("code", "", t.task));
    const add = el("td", "method-add");
    if (state.canEdit) {
      const pick = choose([["", "Add to a journey"], ...state.draft.journeys.map((j) => [j.id, j.name])], "", (id) => {
        if (!id) return;
        const journey = state.draft.journeys.find((j) => j.id === id);
        journey.transactions.push({ task: t.task, name: readable(t.task), system: t.apps[0] ?? "", promise: {}, basis: "proposed" });
        state.open.add(id);
        state.fresh.add(t.task);
        saveDraft();
        draw();
        focusTask(t.task);
      }, `Add ${t.task} to a journey`);
      add.append(pick);
    }
    tr.append(key, el("td", "", t.apps.join(", ") || "Unknown app"), el("td", "num", formatNumber(t.runs)), el("td", "num", formatNumber(t.people)), el("td", "", formatRelative(t.lastSeen)), add);
    table.tBodies[0].append(tr);
  }
  const wrap = el("div", "table-scroll");
  wrap.append(table);
  box.append(wrap);
  return box;
}
// apply_leave → "Apply leave": a first guess at a name, to be edited.
const readable = (key) => { const s = key.replace(/[_.-]+/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

// ---------- Journeys and their tasks ----------

function taskRow(journey, t) {
  const row = el("div", "method-task");
  row.dataset.task = t.task;
  const isNew = state.fresh.has(t.task) || !tasksOf(state.live).some((x) => x.task === t.task);
  const name = field("Task", text(t.name, (v) => { t.name = v; }, { placeholder: "What the person does", max: 80 }), { wide: true });
  const key = isNew && state.canEdit
    ? field("Key the app sends", text(t.task, (v) => { state.fresh.delete(row.dataset.task); t.task = v.trim(); row.dataset.task = t.task; state.fresh.add(t.task); }, { placeholder: "e.g. enrol_course", mono: true }), { about: "Exactly what the app sends as task in task.started. Lower case letters, digits and _ . -" })
    : field("Key", el("code", "method-key", t.task), { about: "What the app sends. It can't change once published, or the task's history would be lost." });
  const system = field("System", text(t.system, (v) => { t.system = v; }, { placeholder: "e.g. NEEV", max: 60 }));
  const promises = PROMISES.map((p) => field(p.unit ? `${p.name} (${p.unit})` : p.name, number(t.promise[p.key], (v) => {
    if (v === undefined || Number.isNaN(v)) delete t.promise[p.key]; else t.promise[p.key] = v;
  }, { step: p.step, max: PROMISE_MAX[p.key], placeholder: "Off" }), { about: `${p.about}. Leave it empty and this check isn't used for the task.` }));
  const basis = field("Basis", choose(BASIS, t.basis, (v) => { t.basis = v; saveDraft(); }, `Basis for ${t.name}`), { about: BASIS_ABOUT });
  const move = field("Journey", choose(state.draft.journeys.map((j) => [j.id, j.name]), journey.id, (id) => {
    journey.transactions.splice(journey.transactions.indexOf(t), 1);
    state.draft.journeys.find((j) => j.id === id).transactions.push(t);
    state.open.add(id);
    saveDraft();
    draw();
    focusTask(t.task);
  }, `Journey for ${t.name}`));
  // Who and what on the first line, the promises on the second.
  row.append(name, key, system, move, el("span", "method-break"), ...promises, basis);
  if (state.canEdit) {
    const remove = button("", "icon-button method-remove", () => {
      journey.transactions.splice(journey.transactions.indexOf(t), 1);
      state.fresh.delete(t.task);
      saveDraft();
      draw();
    }, "trash");
    remove.setAttribute("aria-label", `Remove ${t.name || t.task}`);
    hint(remove, () => ["Remove the task", "Its history stays stored. It just stops counting in Flow."]);
    row.append(remove);
  }
  return row;
}

function journeyBlock(j) {
  const box = el("details", "method-journey");
  box.open = state.open.has(j.id);
  box.addEventListener("toggle", () => { if (box.open) state.open.add(j.id); else state.open.delete(j.id); });
  const summary = el("summary");
  const title = el("span", "method-journey-name", j.name || "New journey");
  const facts = el("span", "method-journey-facts");
  const n = j.transactions.length;
  facts.append(n ? `${n} ${n === 1 ? "task" : "tasks"}` : "No tasks yet");
  if (j.critical) facts.append(pill("Critical", "indigo"));
  summary.append(icon("chevronRight", "method-chevron"), title, facts);
  box.append(summary);

  const body = el("div", "method-journey-body");
  const about = el("div", "method-fields");
  about.append(
    field("Journey", text(j.name, (v) => { j.name = v; title.textContent = v || "New journey"; }, { max: 60 }), { wide: true }),
    field("Goal", text(j.goal, (v) => { j.goal = v; }, { placeholder: "What a good day looks like", max: 120 }), { wide: true }),
    field("Systems", text(j.systems, (v) => { j.systems = v; }, { max: 120 }), { wide: true }),
  );
  const critical = el("label", "method-check");
  const box2 = el("input");
  box2.type = "checkbox";
  box2.checked = j.critical;
  box2.disabled = !state.canEdit;
  box2.addEventListener("change", () => { j.critical = box2.checked; saveDraft(); draw(); });
  critical.append(box2, el("span", "", `Critical: flagged on its own when its Flow is under ${state.draft.floor}%`));
  about.append(critical);
  body.append(about);

  const list = el("div", "method-tasks");
  for (const t of j.transactions) list.append(taskRow(j, t));
  if (!j.transactions.length) list.append(el("p", "quiet-note", "No tasks yet. It shows as “not measured yet” until one is added."));
  body.append(list);

  if (state.canEdit) {
    const tools = el("div", "method-tools");
    tools.append(button("Add a task", "ghost sm", () => {
      let key = "new_task";
      const taken = new Set(tasksOf(state.draft).map((t) => t.task));
      for (let n = 2; taken.has(key); n++) key = `new_task_${n}`;
      j.transactions.push({ task: key, name: "", system: "", promise: {}, basis: "proposed" });
      state.fresh.add(key);
      saveDraft();
      draw();
      focusTask(key);
    }, "plus"));
    const drop = button("Remove journey", "ghost sm method-drop", () => {
      if (j.transactions.length) { note.textContent = "Move or remove its tasks first."; return; }
      state.draft.journeys.splice(state.draft.journeys.indexOf(j), 1);
      saveDraft();
      draw();
    }, "trash");
    const note = el("span", "quiet-note");
    note.setAttribute("aria-live", "polite");
    tools.append(drop, note);
    body.append(tools);
  }
  box.append(body);
  return box;
}

function journeysCard() {
  const box = card("Journeys and tasks", `${state.draft.journeys.length} journeys, ${tasksOf(state.draft).length} tasks`);
  box.classList.add("w8");
  box.append(el("p", "quiet-note", "A moment flowed when it kept every promise its task makes. Leave a promise empty and that check isn't used for the task."));
  const list = el("div", "method-journeys");
  for (const j of state.draft.journeys) list.append(journeyBlock(j));
  box.append(list);
  if (state.canEdit) {
    const form = el("form", "method-new");
    const name = el("input");
    name.type = "text";
    name.placeholder = "New journey, e.g. Transport";
    name.maxLength = 60;
    name.setAttribute("aria-label", "New journey name");
    form.append(name, button("Add journey", "ghost sm", () => form.requestSubmit(), "plus"));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const named = name.value.trim();
      if (!named) return name.focus();
      const id = slug(named, new Set(state.draft.journeys.map((j) => j.id)));
      state.draft.journeys.push({ id, name: named, goal: "", critical: false, systems: "", transactions: [] });
      state.open.add(id);
      saveDraft();
      draw();
    });
    box.append(form);
  }
  return box;
}

// ---------- Settings and history ----------

function settingsCard() {
  const m = state.draft;
  const box = card("Rules", null);
  const fields = el("div", "method-fields");
  fields.append(
    field("Floor for critical journeys (%)", number(m.floor, (v) => { m.floor = v; }, { min: 1, max: 99 }), { about: "A critical journey whose Flow is under this is flagged on its own, however good the rest is." }),
    field("Tried again within (hours)", number(m.retryHours, (v) => { m.retryHours = v; }, { min: 1, max: 72 }), { about: "An unfinished try followed by another within this many hours is one moment, and isn't first time right." }),
    field("Status", choose([["provisional", "Provisional"], ["approved", "Approved"]], m.status, (v) => { m.status = v; saveDraft(); }, "Status"), { about: "Provisional until the promises are signed off by their owners." }),
  );
  box.append(fields, el("p", "quiet-note", `Fixed for privacy: nothing is shown below ${m.kMin} people or ${m.nMin} moments.`));
  return box;
}

function historyCard() {
  const box = card("Versions", "Newest first");
  const list = el("ol", "method-versions");
  for (const v of state.versions) {
    const li = el("li");
    const top = el("div", "method-version-top");
    top.append(el("strong", "", v.version), v.live ? pill("Live", "green") : "");
    const facts = el("span", "quiet-note", `${formatDateTime(v.publishedAt)} · ${v.tasks} tasks in ${v.journeys} journeys`);
    li.append(top, el("span", "method-version-note", v.note || "No note"), facts);
    if (!v.live && !v.usable) li.append(el("span", "quiet-note", "From before Flow, so it can't be made live."));
    if (!v.live && v.usable && state.canEdit) {
      let armed = false;
      const restore = button("Make live", "ghost sm", async () => {
        if (!armed) { armed = true; restore.lastChild.textContent = `Make ${v.version} live again`; return; }
        restore.disabled = true;
        try {
          const response = await fetch("/api/ex/method/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: v.version }) });
          const answer = await response.json();
          if (!response.ok) throw new Error(answer.error?.message ?? "That didn't work.");
          try { localStorage.removeItem(draftKey()); } catch {}
          await load();
        } catch (error) {
          restore.disabled = false;
          restore.lastChild.textContent = error.message;
        }
      });
      li.append(restore);
    }
    list.append(li);
  }
  box.append(list);
  return box;
}

// ---------- Review and publish ----------

const bar = el("div", "method-bar");
bar.setAttribute("aria-live", "polite");
function drawBar(focus = false) {
  const changes = state.canEdit ? diff(state.live, state.draft) : [];
  bar.hidden = !changes.length;
  if (bar.hidden) { state.reviewing = false; bar.replaceChildren(); return; }
  const line = el("div", "method-bar-line");
  const count = el("strong", "", `${changes.length} ${changes.length === 1 ? "change" : "changes"} not published`);
  line.append(count, el("span", "quiet-note", `Draft from version ${state.base}, kept on this browser`));
  const tools = el("div", "method-bar-tools");
  tools.append(
    button("Download", "ghost sm", download, "download"),
    button("Discard", "ghost sm", discard),
    button(state.reviewing ? "Hide review" : "Review and publish", state.reviewing ? "ghost sm" : "primary sm", () => { state.reviewing = !state.reviewing; drawBar(state.reviewing); }),
  );
  line.append(tools);
  bar.replaceChildren(line);
  if (!state.reviewing) return;

  const review = el("div", "method-review");
  const list = el("ul", "method-changes");
  for (const c of changes) list.append(el("li", "", c));
  review.append(list);
  const wrong = problems(state.draft);
  if (wrong.length) {
    const fix = el("div", "method-problems");
    fix.append(icon("alert"), el("strong", "", "Fix before publishing"));
    const ul = el("ul");
    for (const p of wrong) ul.append(el("li", "", p));
    fix.append(ul);
    review.append(fix);
  }
  const form = el("form", "method-publish");
  const note = el("input");
  note.type = "text";
  note.required = true;
  note.maxLength = 300;
  note.placeholder = "Why, in a line. e.g. Learning journey: enrol on a course added";
  note.setAttribute("aria-label", "Why the method is changing");
  note.value = state.note;
  note.addEventListener("input", () => { state.note = note.value; });
  const versions = state.versions.map((v) => v.version);
  const publish = el("button", "primary sm", `Publish as ${nextVersion(versions)}`);
  publish.type = "submit";
  publish.disabled = wrong.length > 0;
  const said = el("p", "quiet-note");
  form.append(note, publish);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    publish.disabled = true;
    try {
      const response = await fetch("/api/ex/method", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method: state.draft, base: state.base, note: note.value.trim() }) });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error?.message ?? "That didn't work.");
      try { localStorage.removeItem(draftKey()); } catch {}
      state.reviewing = false;
      state.note = "";
      await load(`Published ${answer.version}. Scores use it from now, history included.`);
    } catch (error) {
      said.textContent = error.message;
      publish.disabled = false;
    }
  });
  review.append(form, said, el("p", "quiet-note", "Every score, past weeks included, is worked out again with the new version. The one before stays in Versions, and can be made live again."));
  bar.append(review);
  if (focus) note.focus();
}
// The same as the server's: one minor step past the newest.
function nextVersion(versions) {
  const parts = (v) => v.split(".").map(Number);
  const newest = [...versions].sort((a, b) => parts(a)[0] - parts(b)[0] || parts(a)[1] - parts(b)[1]).at(-1) ?? "1.0";
  const [major, minor] = parts(newest);
  return `${major}.${minor + 1}`;
}
// The draft as a file, to keep methods/<company>.json in step with the console.
const download = () => saveFile(state.draft, `method-draft-from-${state.base}.json`);
function saveFile(method, name) {
  const blob = new Blob([`${JSON.stringify(method, null, 2)}\n`], { type: "application/json" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- The page ----------

let flash = "";
function draw() {
  const box = $("content");
  box.className = "board method-board";
  const notes = [];
  if (flash) { notes.push(el("p", "method-flash", flash)); flash = ""; }
  if (state.stale) {
    const stale = el("div", "method-stale");
    const words = el("span", "", `A draft you started from ${state.stale.base} was put aside: ${state.live.version} is live now, and publishing that draft would undo it. You're editing ${state.live.version}.`);
    const tools = el("span", "method-stale-tools");
    tools.append(
      button("Download the old draft", "ghost sm", () => saveFile(state.stale.method, `method-draft-from-${state.stale.base}.json`), "download"),
      button("Let it go", "ghost sm", () => { state.stale = null; try { localStorage.removeItem(draftKey()); } catch {} draw(); }),
    );
    stale.append(icon("alert"), words, tools);
    notes.push(stale);
  }
  if (!state.canEdit) notes.push(el("p", "method-readonly", "Only a workspace owner can change the method. You can read it and its history here."));
  const side = el("div", "side w4");
  side.append(settingsCard(), historyCard());
  box.replaceChildren(...notes, unmappedCard(), journeysCard(), side);
  drawBar();
}

async function load(message = "") {
  const [session, live, versions, unmapped] = await Promise.all([
    fetchJson("/api/session"),
    fetchJson("/api/ex/method"),
    fetchJson("/api/ex/method/versions"),
    fetchJson(`/api/ex/unmapped?days=${state.days}`).catch(() => ({ tasks: [] })),
  ]);
  state.space = `${session.workspace?.slug}/${session.workspace?.sandbox}`;
  state.live = live;
  state.versions = versions.versions;
  state.canEdit = versions.canEdit;
  state.unmapped = unmapped.tasks ?? [];
  // A draft from an older version is kept aside, not loaded: the first edit
  // made now replaces it on this browser.
  const kept = state.canEdit ? loadDraft() : null;
  state.stale = kept && kept.base !== live.version ? kept : null;
  state.draft = kept && !state.stale ? kept.method : structuredClone(live);
  state.base = live.version;
  flash = message;
  draw();
}

// Inside the page, so it sits at the bottom of the content, clear of the sidebar.
document.querySelector("main.page").append(bar);
bar.hidden = true;
load().then(() => { if (location.hash) document.querySelector(location.hash)?.scrollIntoView({ block: "start" }); })
  .catch((error) => blank($("content"), "The method couldn't be loaded", error.message));
