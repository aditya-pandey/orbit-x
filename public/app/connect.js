// orbit experience Connect: register web/mobile/kiosk/server apps, issue write keys, define schemas, import CSVs, and apply packs.
// key, a ready-to-paste snippet and a live "first event" check), describe
// event types with a form instead of hand-written JSON Schema, and start
// from a template pack. Built with textContent only. Keys appear once.

import { setSidebarMenu, setActiveMenu } from "/app/shell.js";
import { el, pill, formatNumber, formatRelative, fetchJson, copyButton, setLive } from "/app/console.js";

const $ = (id) => document.getElementById(id);
const ORIGIN = location.origin;
const VIEWS = {
  sources: { title: "Sources", text: "Websites, apps and servers that send events to this sandbox, each with its own key." },
  events: { title: "Contracts", text: "What each signal is called and what it carries. orbit quarantines payloads that violate the contract." },
  imports: { title: "Imports", text: "Bring in customers and orders you already have, from a CSV file." },
  templates: { title: "Templates", text: "Start from a ready-made set of event types, audiences, offers and draft journeys." },
};
const state = { session: null, setup: null, sources: [], schemas: [], watching: null, watchTimer: null };

async function send(method, url, body) {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error?.message ?? `HTTP ${response.status}`);
  return answer;
}
const say = (id, text, ok = false) => {
  $(id).textContent = text;
  $(id).className = ok ? "form-success" : "form-message";
};
const canEdit = () => state.session?.role !== "viewer";
const isOwner = () => state.session?.role === "owner" || state.session?.role === "admin";

function codeBlock(text) {
  const wrap = el("div", "code-wrap");
  const pre = el("pre", "snippet mono", text);
  const copy = el("button", "secondary sm code-copy", "Copy");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(pre);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      copy.textContent = "Selected: press Cmd/Ctrl+C";
    }
    setTimeout(() => (copy.textContent = "Copy"), 2000);
  });
  wrap.append(pre, copy);
  return wrap;
}

// ---------- Snippets: exactly what to paste, per kind ----------

function snippets(kind, key) {
  const k = key ?? "YOUR_WRITE_KEY";
  if (kind === "web") {
    const sdk = `${ORIGIN}/sdk/v1/orbit.js`;
    return [
      ["1. In the <head> of every page (calls made before the SDK arrives are queued)", `<script>\n  !function(w,d,u,c){var o=w.Orbit=w.Orbit||{q:[],config:c};\n  ["track","identify","consent","pageView","screenView","decide","refreshPlacements","showConsentBanner","debug"]\n  .forEach(function(m){o[m]=o[m]||function(){var a=arguments;return new Promise(function(r){o.q.push([m,a,r])})}});\n  var s=d.createElement("script");s.async=1;s.src=u;d.head.appendChild(s)\n  }(window,document,"${sdk}",{key:"${k}",privacyUrl:"/privacy"});\n</script>`],
      ["Or, simpler, a plain tag (calls only work once it has loaded)", `<script src="${sdk}"\n        data-key="${k}"\n        data-privacy-url="/privacy" defer></script>`],
      ["2. At the moments that matter", `// e.g. when a workflow finishes\nOrbit.track("task.completed", { task: "leave.apply", clicks: 3, ms: 18400 });\n\n// when someone signs in: links this browser or device to the person\nOrbit.identify("104233", { locationId: "plant_gurgaon", persona: "associate" });`],
      ["3. Optional: a placement spot orbit may fill with a nudge", `<aside data-orbit-placement="home-nudge">\n  <p data-orbit-headline>Default headline</p>\n  <p data-orbit-body>Default message</p>\n  <a data-orbit-cta href="/inbox">Open inbox</a>\n</aside>`],
      ["Good to know", "- Route changes in SPAs (React, Vue...) can be tracked automatically via Orbit.pageView() or screenView().\n- Already have consent managed? Pass consent:\"external\" in config and call Orbit.consent(true) or Orbit.consent(false).\n- Add ?orbit_debug=1 to any URL to inspect SDK decisions and queued signals in the browser console."],
    ];
  }
  if (kind === "mobile") {
    return [
      ["Send each signal as JSON over HTTPS (or up to 50 at once: POST /collect/batch?k=<key> with { sentAt, events: [...] })", `POST ${ORIGIN}/collect\nContent-Type: application/json\nX-Orbit-Key: ${k}\n\n{\n  "eventId": "<a new UUID for every event>",\n  "visitorId": "<one UUID, made once and kept on the device>",\n  "type": "screen.viewed",\n  "timestamp": "2026-12-10T10:31:00.000Z",\n  "sentAt": "2026-12-10T10:31:02.000Z",\n  "payload": { "screen": "home" }\n}`],
      ["The app must also", "- ask for consent before sending anything\n- keep unsent events in a queue and retry with growing gaps\n- send user.identified { customerId } when someone signs in\n- ask GET /api/decide?visitorId=...&placement=...&k=<key> for in-app offers"],
    ];
  }
  return [
    ["From your back end (never from a browser)", `curl -X POST ${ORIGIN}/collect/server \\\n  -H "Content-Type: application/json" \\\n  -H "X-Orbit-Key: ${k}" \\\n  -d '{ "eventId": "<a new UUID>", "customerId": "104233",\n        "type": "task.completed", "timestamp": "2026-12-10T10:31:00Z",\n        "payload": { "task": "leave.apply", "clicks": 3, "ms": 14000 } }'`],
  ];
}

// The panel after creating a source or a new key: the key once, the
// snippets, and a live check that turns green when events arrive.
function showSetup(source, key) {
  const panel = el("section", "card setup-card");
  const head = el("div", "card-head");
  const title = el("div", "card-head-title");
  title.append(el("h2", "", `Set up "${source.name}"`), el("p", "", "Copy the write key now: it is shown only once. orbit keeps only a salted hash."));
  const close = el("button", "ghost sm", "Close");
  close.type = "button";
  close.addEventListener("click", () => {
    stopWatching();
    $("setup-panel").replaceChildren();
  });
  head.append(title, close);
  const body = el("div", "card-body setup-body");
  if (key) {
    const keyRow = el("div", "secret-row");
    keyRow.append(el("span", "text-sm font-semibold", "Write key"), copyButton(key));
    const secret = el("div", "secret");
    secret.append(keyRow);
    body.append(secret);
  }
  for (const [label, code] of snippets(source.kind, key)) {
    body.append(el("div", "text-sm font-semibold", label), codeBlock(code));
  }
  if (source.kind === "web") {
    body.append(el("p", "text-sm muted", "The site's address must be on the \"Websites allowed to send\" list below, or browsers will block it."));
  }
  const watch = el("div", "watch");
  watch.id = "watch";
  body.append(watch);
  panel.append(head, body);
  $("setup-panel").replaceChildren(panel);
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
  startWatching(source.id);
}

function stopWatching() {
  clearTimeout(state.watchTimer);
  state.watching = null;
}

async function startWatching(id) {
  stopWatching();
  state.watching = id;
  const tick = async () => {
    if (state.watching !== id) return;
    const box = $("watch");
    if (!box) return;
    try {
      const s = await fetchJson(`/api/sources/${encodeURIComponent(id)}/status`);
      const head = el("div", `watch-head ${s.total ? "is-live" : "is-waiting"}`);
      head.append(el("span", "watch-dot"), el("strong", "", s.total ? `Receiving: ${formatNumber(s.total)} event${s.total === 1 ? "" : "s"}, last ${formatRelative(s.lastSeen)}` : "Waiting for the first event…"));
      const items = [head];
      if (!s.total) items.push(el("p", "text-sm muted", "Open your site or app and click around. This checks every few seconds."));
      if (s.latest.length) {
        const list = el("ul", "watch-list");
        for (const e of s.latest) list.append(el("li", "", `${e.type} · ${formatRelative(e.at)}`));
        items.push(list);
      }
      if (s.rejected.length) {
        items.push(el("div", "text-sm font-semibold watch-bad", "Refused events from this source"));
        const list = el("ul", "watch-list");
        for (const r of s.rejected) list.append(el("li", "", `${r.code}: ${r.reason} · ${formatRelative(r.at)}`));
        items.push(list);
      }
      box.replaceChildren(...items);
    } catch (error) {
      box.replaceChildren(el("p", "form-message", error.message));
    }
    state.watchTimer = setTimeout(tick, 3000);
  };
  tick();
}

// ---------- Sources ----------

function renderSources() {
  const kinds = { web: "Website", mobile: "Mobile app", server: "Server" };
  const items = state.sources.map((s) => {
    const card = el("div", `source${s.active ? "" : " is-off"}`);
    const top = el("div", "source-top");
    top.append(el("strong", "", s.name), pill(kinds[s.kind] ?? s.kind, s.kind === "server" ? "indigo" : s.kind === "mobile" ? "cyan" : "blue"));
    if (!s.active) top.append(pill("off", "amber"));
    const stats = el("div", "text-sm muted", s.eventCount ? `${formatNumber(s.eventCount)} events · last ${formatRelative(s.lastSeen)}` : "No events yet");
    const id = el("div", "text-xs muted mono", s.id);
    const actions = el("div", "source-actions");
    const setup = el("button", "secondary sm", "Setup and status");
    setup.type = "button";
    setup.addEventListener("click", () => showSetup(s, null));
    actions.append(setup);
    if (s.id === "csv-import") {
      actions.replaceChildren(el("span", "text-xs muted", "Built in: stores imported files, has no key."));
    } else if (canEdit()) {
      let armed = false;
      const rotate = el("button", "ghost sm", "New key");
      rotate.type = "button";
      rotate.addEventListener("click", async () => {
        if (!armed) {
          armed = true;
          rotate.textContent = "Old key stops working. Click again";
          setTimeout(() => { armed = false; rotate.textContent = "New key"; }, 4000);
          return;
        }
        try {
          const answer = await send("POST", `/api/sources/${encodeURIComponent(s.id)}/rotate`);
          showSetup(s, answer.key);
          await load();
        } catch (error) {
          say("page-message", error.message);
        }
      });
      const toggle = el("button", "ghost sm", s.active ? "Switch off" : "Switch on");
      toggle.type = "button";
      toggle.addEventListener("click", async () => {
        try {
          await send("PATCH", `/api/sources/${encodeURIComponent(s.id)}`, { active: !s.active });
          await load();
        } catch (error) {
          say("page-message", error.message);
        }
      });
      actions.append(rotate, toggle);
    }
    card.append(top, stats, id, actions);
    return card;
  });
  if (!items.length) items.push(el("p", "empty", "No sources yet. Add one above to get a key and a snippet."));
  $("sources-list").replaceChildren(...items);
  const ws = state.session.workspace;
  $("sources-sub").textContent = `Each key works only in ${ws.name} · ${ws.sandbox}.`;
}

function renderSites() {
  const ws = state.session.workspace;
  const sites = state.setup.websites;
  const chips = el("div", "chips");
  for (const origin of sites) {
    const chip = el("span", "chip");
    chip.append(el("span", "mono", origin));
    if (isOwner()) {
      const x = el("button", "chip-x", "×");
      x.type = "button";
      x.setAttribute("aria-label", `Remove ${origin}`);
      x.addEventListener("click", async () => {
        try {
          await send("DELETE", `/api/admin/workspaces/${encodeURIComponent(ws.slug)}/origins`, { sandbox: ws.sandbox, origin });
          await load();
        } catch (error) {
          say("page-message", error.message);
        }
      });
      chip.append(x);
    }
    chips.append(chip);
  }
  if (!sites.length) chips.append(el("span", "text-sm muted", "None yet: no website can send from a browser."));
  const items = [chips];
  if (isOwner()) {
    const add = el("form", "inline-add");
    const input = el("input");
    input.type = "text";
    input.placeholder = "https://shop.example";
    input.setAttribute("aria-label", "Website address");
    const go = el("button", "secondary sm", "Allow");
    go.type = "submit";
    add.append(input, go);
    add.addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await send("POST", `/api/admin/workspaces/${encodeURIComponent(ws.slug)}/origins`, { sandbox: ws.sandbox, origin: input.value.trim() });
        await load();
      } catch (error) {
        say("page-message", error.message);
      }
    });
    items.push(add);
  } else {
    items.push(el("p", "text-sm muted", "Only a workspace owner can change this list."));
  }
  $("sites").replaceChildren(...items);
}

$("source-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const kind = document.querySelector('input[name="kind"]:checked')?.value ?? "web";
  try {
    const answer = await send("POST", "/api/sources/new", { name: $("s-name").value.trim(), kind });
    say("source-message", `Created "${answer.name}".`, true);
    $("s-name").value = "";
    await load();
    showSetup(answer, answer.key);
  } catch (error) {
    say("source-message", error.message);
  }
});

// ---------- Event type builder ----------

const FIELD_TYPES = [["text", "Text"], ["id", "ID or code"], ["number", "Number"], ["integer", "Whole number"], ["boolean", "Yes / no"], ["choice", "One of a list"]];
let fields = [];
let editing = null;

function blankField() {
  return { name: "", type: "text", required: true, max: "", min: "", choices: "", pattern: "" };
}

// A field from an existing schema property (custom patterns are kept).
function fieldFrom(name, spec, required) {
  const f = { ...blankField(), name, required };
  if (Array.isArray(spec.enum)) return { ...f, type: "choice", choices: spec.enum.join(", ") };
  if (spec.type === "boolean") return { ...f, type: "boolean" };
  if (spec.type === "number" || spec.type === "integer") return { ...f, type: spec.type, min: spec.minimum ?? "", max: spec.maximum ?? "" };
  // Only the builder's own "ID or code" rule is read back as one; any other
  // pattern is kept exactly, so re-saving never loosens a rule.
  const idRule = typeof spec.pattern === "string" ? spec.pattern.match(/^\^\[A-Za-z0-9_-\]\{1,(\d+)\}\$$/) : null;
  if (idRule) return { ...f, type: "id", max: idRule[1] };
  return { ...f, type: "text", max: spec.maxLength ?? "", pattern: spec.pattern ?? "" };
}

function propertyOf(f) {
  if (f.type === "choice") return { enum: f.choices.split(",").map((c) => c.trim()).filter(Boolean) };
  if (f.type === "boolean") return { type: "boolean" };
  if (f.type === "number" || f.type === "integer") {
    const p = { type: f.type };
    if (f.min !== "") p.minimum = Number(f.min);
    if (f.max !== "") p.maximum = Number(f.max);
    return p;
  }
  if (f.type === "id") return { type: "string", pattern: `^[A-Za-z0-9_-]{1,${Number(f.max) || 60}}$` };
  const p = { type: "string", minLength: 1, maxLength: Number(f.max) || 200 };
  if (f.pattern) p.pattern = f.pattern;
  return p;
}

function builtSchema() {
  const used = fields.filter((f) => f.name.trim());
  const extra = editing?.payloadSchema?.additionalProperties === true;
  const schema = { type: "object", required: used.filter((f) => f.required).map((f) => f.name.trim()), additionalProperties: extra, properties: {} };
  for (const f of used) schema.properties[f.name.trim()] = propertyOf(f);
  if (extra && editing?.payloadSchema?.minProperties) schema.minProperties = editing.payloadSchema.minProperties;
  return schema;
}

function renderFields() {
  const rows = fields.map((f, i) => {
    const row = el("li", "field-row");
    const name = el("input");
    name.type = "text";
    name.placeholder = "fieldName";
    name.className = "mono";
    name.value = f.name;
    name.setAttribute("aria-label", "Field name");
    name.addEventListener("input", () => { f.name = name.value; preview(); });
    const type = el("select");
    type.setAttribute("aria-label", "Field type");
    for (const [v, label] of FIELD_TYPES) {
      const o = el("option", "", label);
      o.value = v;
      type.append(o);
    }
    type.value = f.type;
    type.addEventListener("change", () => { f.type = type.value; renderFields(); });
    const extra = el("span", "field-extra");
    const small = (placeholder, key, width = "6em") => {
      const input = el("input");
      input.type = key === "choices" ? "text" : "number";
      input.placeholder = placeholder;
      input.value = f[key];
      input.style.width = width;
      input.setAttribute("aria-label", placeholder);
      input.addEventListener("input", () => { f[key] = input.value; preview(); });
      return input;
    };
    if (f.type === "text") extra.append(small("max length", "max"));
    if (f.type === "id") extra.append(small("max length", "max"));
    if (f.type === "number" || f.type === "integer") extra.append(small("min", "min"), small("max", "max"));
    if (f.type === "choice") extra.append(small("a, b, c", "choices", "14em"));
    if (f.pattern && f.type === "text") extra.append(el("span", "text-xs muted mono", `pattern ${f.pattern}`));
    const req = el("label", "chk-inline");
    const box = el("input");
    box.type = "checkbox";
    box.checked = f.required;
    box.addEventListener("change", () => { f.required = box.checked; preview(); });
    req.append(box, "required");
    const remove = el("button", "ghost sm", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => { fields.splice(i, 1); renderFields(); });
    row.append(name, type, extra, req, remove);
    return row;
  });
  $("b-fields").replaceChildren(...rows);
  preview();
}

function preview() {
  $("b-json").textContent = JSON.stringify(builtSchema(), null, 2);
}

function loadIntoBuilder(schema) {
  editing = schema;
  $("b-type").value = schema?.type ?? "";
  $("b-type").readOnly = Boolean(schema);
  $("b-one").value = schema?.labelSingular ?? "";
  $("b-many").value = schema?.labelPlural ?? "";
  $("b-kind").value = schema?.sourceKind ?? "any";
  const props = schema?.payloadSchema?.properties ?? {};
  const req = new Set(schema?.payloadSchema?.required ?? []);
  fields = schema ? Object.entries(props).map(([n, spec]) => fieldFrom(n, spec, req.has(n))) : [blankField()];
  $("builder-h").textContent = schema ? `Edit ${schema.type}` : "Describe an event";
  say("builder-message", "");
  renderFields();
}

$("b-add").addEventListener("click", () => { fields.push(blankField()); renderFields(); });
$("b-reset").addEventListener("click", () => loadIntoBuilder(null));
$("builder").addEventListener("submit", async (event) => {
  event.preventDefault();
  const type = $("b-type").value.trim();
  if (!/^[a-z0-9._-]{1,80}$/.test(type) || !type.includes(".")) return say("builder-message", "Name it like thing.happened: lowercase, with a dot.");
  const names = fields.map((f) => f.name.trim()).filter(Boolean);
  if (names.some((n) => !/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(n))) return say("builder-message", "Field names start with a letter and use letters, numbers and _ only.");
  if (new Set(names).size !== names.length) return say("builder-message", "Two fields have the same name.");
  if (fields.some((f) => f.type === "choice" && f.name.trim() && !f.choices.trim())) return say("builder-message", "List the choices for each 'one of a list' field.");
  try {
    await send("POST", "/api/schemas", {
      type, sourceKind: $("b-kind").value, payloadSchema: builtSchema(),
      labelSingular: $("b-one").value.trim() || type, labelPlural: $("b-many").value.trim() || type, active: true,
    });
    say("builder-message", `Saved ${type}. Events of this kind are checked against it from now on.`, true);
    await load();
    loadIntoBuilder(state.schemas.find((s) => s.type === type) ?? null);
  } catch (error) {
    say("builder-message", error.message);
  }
});

function renderTypes() {
  const q = $("t-filter").value.trim().toLowerCase();
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["Event type", "Fields", "Who may send", "Events", "Last seen"]) hr.append(el("th", h === "Events" ? "num" : "", h));
  thead.append(hr);
  const body = el("tbody");
  for (const s of state.schemas.filter((x) => !q || `${x.type} ${x.labelPlural}`.toLowerCase().includes(q))) {
    const row = el("tr", "clickable");
    row.tabIndex = 0;
    row.addEventListener("click", () => { loadIntoBuilder(s); $("builder-h").scrollIntoView({ behavior: "smooth" }); });
    row.addEventListener("keydown", (e) => { if (e.key === "Enter") row.click(); });
    const name = el("td");
    name.append(el("div", "mono font-semibold", s.type), el("div", "text-xs muted", s.labelPlural));
    const props = Object.keys(s.payloadSchema?.properties ?? {});
    row.append(name, el("td", "text-sm", props.join(", ") || "none"), el("td", "", s.sourceKind), el("td", "num", formatNumber(s.eventCount ?? 0)), el("td", "nowrap", s.lastSeen ? formatRelative(s.lastSeen) : "never"));
    body.append(row);
  }
  $("types-table").replaceChildren(thead, body);
}
$("t-filter").addEventListener("input", renderTypes);

// ---------- Imports ----------

const imp = { csv: "", fileName: "", plan: null };

function renderImportTypes() {
  const select = $("i-type");
  const current = select.value;
  const usable = state.schemas.filter((s) => s.active !== false && (s.sourceKind === "any" || s.sourceKind === "server"));
  select.replaceChildren(...usable.map((s) => {
    const o = el("option", "", `${s.type} (${s.labelPlural})`);
    o.value = s.type;
    return o;
  }));
  const preferred = ["order.completed", "profile.updated"].find((t) => usable.some((s) => s.type === t));
  select.value = usable.some((s) => s.type === current) ? current : preferred ?? usable[0]?.type ?? "";
}

function columnSelect(value, { none, label }) {
  const select = el("select");
  select.setAttribute("aria-label", label);
  const options = none ? [["", none], ...imp.plan.headers.map((h) => [h, h])] : imp.plan.headers.map((h) => [h, h]);
  for (const [v, text] of options) {
    const o = el("option", "", text);
    o.value = v;
    select.append(o);
  }
  select.value = value ?? "";
  select.addEventListener("change", () => checkFile(currentMapping()));
  return select;
}

// The mapping as the form shows it now.
function currentMapping() {
  const box = $("import-plan");
  const fields = {};
  for (const select of box.querySelectorAll("select[data-field]")) if (select.value) fields[select.dataset.field] = select.value;
  return {
    customerId: box.querySelector("select[data-role=customer]").value,
    timestamp: box.querySelector("select[data-role=time]").value || null,
    idColumn: box.querySelector("select[data-role=id]").value || null,
    fields,
    extraColumns: Boolean(box.querySelector("input[data-role=extra]")?.checked),
  };
}

function renderPlan(plan) {
  imp.plan = plan;
  const box = $("import-plan");
  box.hidden = false;
  const map = el("div", "map-grid");
  const row = (label, hint, control) => {
    const l = el("div", "map-label");
    l.append(el("strong", "", label), el("span", "text-xs muted", hint));
    map.append(l, control);
  };
  const m = plan.mapping;
  const customer = columnSelect(m.customerId, { none: "Choose…", label: "Customer ID column" });
  customer.dataset.role = "customer";
  row("Customer ID", "who the row is about (required)", customer);
  const time = columnSelect(m.timestamp, { none: "None: use the time of the import", label: "Time column" });
  time.dataset.role = "time";
  row("When it happened", "2026-12-09 or 2026-12-09T14:30:00Z; no zone means UTC", time);
  const id = columnSelect(m.idColumn, { none: "None: identical rows count once", label: "Row ID column" });
  id.dataset.role = "id";
  row("Row ID", "e.g. an order number; importing again never doubles it", id);
  for (const f of plan.fields) {
    const select = columnSelect(m.fields[f.name], { none: f.required ? "Choose… (required)" : "Leave empty", label: `Column for ${f.name}` });
    select.dataset.field = f.name;
    row(f.name, `${f.kind}${f.choices ? `: ${f.choices.join(", ")}` : ""}${f.required ? " · required" : ""}`, select);
  }
  const parts = [map];
  if (plan.open) {
    const extra = el("label", "chk-inline");
    const box2 = el("input");
    box2.type = "checkbox";
    box2.dataset.role = "extra";
    box2.checked = Boolean(m.extraColumns);
    box2.addEventListener("change", () => checkFile(currentMapping()));
    extra.append(box2, "Also bring the other columns, named by their header");
    parts.push(extra);
  }

  const summary = el("div", `import-summary ${plan.refused ? "has-problems" : "all-good"}`);
  summary.append(el("strong", "", `${formatNumber(plan.total)} rows: ${formatNumber(plan.ready)} ready, ${formatNumber(plan.refused)} refused`));
  parts.push(summary);
  if (plan.problems.length) {
    const t = el("table", "problems");
    const head = el("tr");
    for (const h of ["Row", "Problem", "Details"]) head.append(el("th", "", h));
    t.append(el("thead"), el("tbody"));
    t.tHead.append(head);
    for (const p of plan.problems) {
      const r = el("tr");
      r.append(el("td", "num", String(p.row)), el("td", "mono text-xs", p.code), el("td", "text-sm", p.message));
      t.tBodies[0].append(r);
    }
    const wrap = el("div", "table-wrap");
    wrap.append(t);
    parts.push(el("div", "text-sm font-semibold", plan.refused > plan.problems.length ? `First ${plan.problems.length} problems` : "Problems"), wrap);
  }
  if (plan.sample.length) {
    const details = el("details", "schema-preview");
    details.append(el("summary", "", "The first events, as they would be stored"));
    details.append(el("pre", "snippet mono", plan.sample.map((s) => `row ${s.row} · ${s.customerId} · ${s.time}\n${JSON.stringify(s.payload)}`).join("\n\n")));
    parts.push(details);
  }
  const actions = el("div", "builder-actions");
  const msg = el("span", "form-message");
  msg.setAttribute("aria-live", "polite");
  if (canEdit() && plan.ready > 0) {
    let armed = false;
    const label = () => `Import ${formatNumber(plan.ready)} row${plan.ready === 1 ? "" : "s"} into ${state.session.workspace.name} · ${state.session.workspace.sandbox}`;
    const go = el("button", "primary", label());
    go.type = "button";
    go.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        go.textContent = "Events can't be edited afterwards. Click again";
        setTimeout(() => { armed = false; go.textContent = label(); }, 5000);
        return;
      }
      go.disabled = true;
      try {
        const result = await send("POST", "/api/imports", { csv: imp.csv, fileName: imp.fileName, eventType: plan.eventType, mapping: currentMapping() });
        msg.textContent = `Imported: ${formatNumber(result.stored)} stored, ${formatNumber(result.duplicates)} already there, ${formatNumber(result.refused)} refused. Profiles and audiences update in a few seconds.`;
        msg.className = "form-success";
        await renderImports();
      } catch (error) {
        msg.textContent = error.message;
        msg.className = "form-message";
        go.disabled = false;
      }
    });
    actions.append(go, msg);
  } else if (!plan.ready) {
    actions.append(el("span", "text-sm muted", "No row is ready yet: fix the columns above or the file."));
  }
  parts.push(actions);
  box.replaceChildren(...parts);
}

async function checkFile(mapping) {
  if (!imp.csv) return say("import-message", "Choose a CSV file first.");
  say("import-message", "Checking…", true);
  try {
    const plan = await send("POST", "/api/imports/preview", { csv: imp.csv, fileName: imp.fileName, eventType: $("i-type").value, mapping });
    say("import-message", "");
    renderPlan(plan);
  } catch (error) {
    $("import-plan").hidden = true;
    say("import-message", error.message);
  }
}

$("i-file").addEventListener("change", async () => {
  const file = $("i-file").files[0];
  imp.csv = "";
  $("import-plan").hidden = true;
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return say("import-message", "That file is over 5 MB; split it into smaller files.");
  imp.csv = await file.text();
  imp.fileName = file.name;
  checkFile(null);
});
// A different event type has different fields: guess the columns again.
$("i-type").addEventListener("change", () => { if (imp.csv) checkFile(null); });
$("import-form").addEventListener("submit", (event) => {
  event.preventDefault();
  checkFile(imp.plan && imp.plan.eventType === $("i-type").value ? currentMapping() : null);
});

async function renderImports() {
  renderImportTypes();
  const { imports } = await fetchJson("/api/imports");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["File", "Rows became", "Stored", "Already there", "Refused", "By", "When"]) hr.append(el("th", ["Stored", "Already there", "Refused"].includes(h) ? "num" : "", h));
  thead.append(hr);
  const body = el("tbody");
  for (const i of imports) {
    const r = el("tr");
    const refused = el("td", "num", formatNumber(i.refused));
    if (i.refused) refused.title = i.problems.slice(0, 5).map((p) => `row ${p.row}: ${p.message}`).join("\n");
    r.append(el("td", "", i.fileName), el("td", "mono text-sm", i.eventType), el("td", "num", formatNumber(i.stored)), el("td", "num", formatNumber(i.duplicates)), refused, el("td", "", i.importedBy), el("td", "nowrap", formatRelative(i.createdAt)));
    body.append(r);
  }
  if (!imports.length) {
    const r = el("tr");
    const td = el("td", "empty", "No imports yet.");
    td.colSpan = 7;
    r.append(td);
    body.append(r);
  }
  $("imports-table").replaceChildren(thead, body);
}

// ---------- Templates ----------

async function renderPacks() {
  const { packs } = await fetchJson("/api/packs");
  const cards = packs.map((p) => {
    const card = el("section", "card pack");
    const head = el("div", "card-head");
    const title = el("div", "card-head-title");
    title.append(el("h2", "", p.title), el("p", "", p.description));
    head.append(title);
    const body = el("div", "card-body");
    const counts = el("div", "pack-counts");
    const count = (n, label, here) => {
      const box = el("div", "");
      box.append(el("strong", "", String(n)), el("span", "", label), el("span", "text-xs muted", here ? `${here} already here` : "new"));
      return box;
    };
    counts.append(count(p.eventTypes.length, "event types", p.alreadyHere.eventTypes), count(p.audiences.length, "audiences", p.alreadyHere.audiences), count(p.offers.length, "offers", p.alreadyHere.offers), count(p.journeys.length, "journeys", p.alreadyHere.journeys));
    const detail = el("details", "pack-detail");
    detail.append(el("summary", "", "What's inside"));
    for (const [label, list] of [["Event types", p.eventTypes], ["Audiences", p.audiences], ["Spots", p.spots], ["Offers", p.offers], ["Journeys (drafts unless the template says live)", p.journeys]]) {
      detail.append(el("div", "text-sm font-semibold", label), el("p", "text-sm muted", list.join(", ") || "none"));
    }
    const actions = el("div", "builder-actions");
    const msg = el("span", "form-message");
    if (isOwner()) {
      let armed = false;
      const apply = el("button", "primary sm", `Apply to ${state.session.workspace.sandbox}`);
      apply.type = "button";
      apply.addEventListener("click", async () => {
        if (!armed) {
          armed = true;
          apply.textContent = "Adds and updates all of the above. Click again";
          setTimeout(() => { armed = false; apply.textContent = `Apply to ${state.session.workspace.sandbox}`; }, 5000);
          return;
        }
        apply.disabled = true;
        try {
          const result = await send("POST", `/api/packs/${encodeURIComponent(p.name)}/apply`);
          msg.textContent = [result.summary, ...result.notes].join(" ");
          msg.className = "form-success";
          await load();
          await renderPacks();
        } catch (error) {
          msg.textContent = error.message;
          msg.className = "form-message";
          apply.disabled = false;
        }
      });
      actions.append(apply, msg);
    } else {
      actions.append(el("span", "text-sm muted", "A workspace owner can apply templates."));
    }
    body.append(counts, detail, actions);
    card.append(head, body);
    return card;
  });
  $("packs").replaceChildren(...cards);
}

// ---------- Views and start ----------

function showView(view) {
  if (!VIEWS[view]) view = "sources";
  for (const node of document.querySelectorAll(".view")) node.hidden = node.dataset.view !== view;
  $("view-title").textContent = VIEWS[view].title;
  $("view-text").textContent = VIEWS[view].text;
  setActiveMenu(`view-${view}`);
  if (location.hash !== `#${view}`) history.replaceState(null, "", `#${view}`);
  if (view === "templates") renderPacks().catch((e) => say("page-message", e.message));
  if (view === "imports") renderImports().catch((e) => say("page-message", e.message));
}

async function load() {
  const [setup, sources, schemas] = await Promise.all([fetchJson("/api/setup"), fetchJson("/api/sources"), fetchJson("/api/schemas")]);
  state.setup = setup;
  state.sources = sources.sources;
  state.schemas = schemas.schemas.filter((s) => s.type !== "smoke.test");
  renderSources();
  renderSites();
  renderTypes();
}

async function start() {
  state.session = await fetchJson("/api/session");
  if (!state.session.workspace) {
    say("page-message", "You don't have access to a workspace yet.");
    return;
  }
  setSidebarMenu([
    { label: "Connect", items: [
      { id: "view-sources", label: "Sources", icon: "external" },
      { id: "view-events", label: "Event types", icon: "layers" },
      { id: "view-imports", label: "Imports", icon: "upload" },
      { id: "view-templates", label: "Templates", icon: "sparkles" },
    ] },
    { label: "Then", items: [
      { id: "stream", label: "Live signals", icon: "activity", href: "/app/signals" },
      { id: "overview", label: "Overview", icon: "home", href: "/app" },
    ] },
  ], (id) => showView(id.replace("view-", "")));
  await load();
  setLive(true);
  if (!canEdit()) {
    for (const form of ["source-form", "builder", "import-form"]) $(form).querySelectorAll("input, select, button").forEach((n) => { n.disabled = true; });
    say("page-message", "You can look around, but only editors and owners can change things here.");
  }
  loadIntoBuilder(null);
  showView(location.hash.slice(1));
  window.addEventListener("hashchange", () => showView(location.hash.slice(1)));
}

start().catch((error) => say("page-message", error.message));
