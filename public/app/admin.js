// orbit experience Admin: workspaces (settings, features, shift windows, sandboxes, allowed origins, members),
// people (add, reset password, disable, platform admin), the audit log, and
// your own password. A platform admin sees everything; a workspace owner
// sees their workspaces and their audit log; everyone sees My account.
// Built with textContent only. Keys and temporary passwords appear once.

import { setActiveTab, setPageTabs } from "/app/shell.js";
import { el, emptyState, pill, formatDateTime, formatRelative, formatNumber, fetchJson, copyButton, setLive } from "/app/console.js";

const $ = (id) => document.getElementById(id);
const ROLES = ["viewer", "editor", "owner"];
const VIEWS = {
  workspaces: { title: "Workspaces", text: "Each workspace isolates an app portfolio or tenant with dedicated prod and dev sandboxes." },
  users: { title: "People", text: "Everyone who can sign in, and what they may do in each workspace." },
  audit: { title: "Audit log", text: "Every change made through the console or its API." },
  account: { title: "My account", text: "Change your own password." },
};

const state = { me: null, data: null, session: null };

async function send(method, url, body) {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error?.message ?? `HTTP ${response.status}`);
  return answer;
}

function message(id, text, ok = false) {
  const node = $(id);
  node.textContent = text;
  node.className = ok ? "form-success" : "form-message";
}

// A secret shown once, with a Copy button and a plain warning.
function showOnce(target, title, rows) {
  const box = el("div", "secret");
  box.append(el("strong", "", title), el("p", "text-sm", "Shown once now: copy it somewhere safe. orbit keeps only a hash."));
  for (const [label, value] of rows) {
    const line = el("div", "secret-row");
    line.append(el("span", "text-sm muted", label), copyButton(value));
    box.append(line);
  }
  target.replaceChildren(box);
  target.hidden = false;
}

// ---------- Views ----------

function showView(view) {
  if (!VIEWS[view]) view = "workspaces";
  for (const node of document.querySelectorAll(".view")) node.hidden = node.dataset.view !== view;
  $("view-text").textContent = VIEWS[view].text;
  $("go-create").hidden = view !== "workspaces" || $("create-card").hidden;
  setActiveTab(`view-${view}`);
  if (location.hash !== `#${view}`) history.replaceState(null, "", `#${view}`);
  if (view === "audit") loadAudit();
}

function buildMenu() {
  const items = [];
  if (state.me.platformAdmin || state.me.owns > 0) items.push({ id: "view-workspaces", label: "Workspaces", icon: "layers" });
  if (state.me.platformAdmin) items.push({ id: "view-users", label: "People", icon: "users" });
  if (state.me.platformAdmin || state.me.owns > 0) items.push({ id: "view-audit", label: "Audit log", icon: "clock" });
  items.push({ id: "view-account", label: "My account", icon: "shield" });
  setPageTabs(items, (id) => showView(id.replace("view-", "")));
}

// ---------- Workspaces ----------

function settingsForm(w) {
  const s = w.settings;
  const form = el("form", "builder");
  form.noValidate = true;
  const fields = el("div", "builder-fields");
  const field = (label, key, value, attrs = {}) => {
    const wrap = el("label", "", label);
    const input = el("input");
    input.type = attrs.type ?? "text";
    input.value = value ?? "";
    input.dataset.key = key;
    for (const [k, v] of Object.entries(attrs)) if (k !== "type") input.setAttribute(k, v);
    wrap.append(input);
    fields.append(wrap);
  };
  field("Name", "name", w.name, { maxlength: "80" });
  field("Time zone", "timeZone", s.timeZone);
  field("Currency", "currency", s.currency, { maxlength: "3" });
  field("Main conversion (event)", "conversion", s.conversion);
  field("Its name in reports", "conversionLabel", s.conversionLabel, { maxlength: "40" });
  field("Days to keep events", "retentionDays", s.retentionDays, { type: "number", min: "1" });
  field("Link to the site or app", "appUrl", s.appUrl, { placeholder: "https://..." });
  const test = el("label", "chk-inline");
  const box = el("input");
  box.type = "checkbox";
  box.checked = s.allowTestTraffic;
  box.dataset.key = "allowTestTraffic";
  test.append(box, " Accept test traffic");
  const actions = el("div", "builder-actions");
  const save = el("button", "primary sm", "Save settings");
  save.type = "submit";
  const shiftLabel = el("label", "map-label");
  shiftLabel.append(el("span", "text-sm font-semibold", "Shift windows (quiet hours for personalization)"));
  const shiftInput = el("input");
  shiftInput.type = "text";
  shiftInput.className = "mono text-xs";
  shiftInput.value = Object.entries(w.settings.shiftWindows ?? {})
    .map(([c, [s, e]]) => `${c}: ${s}-${e}`)
    .join(", ");
  shiftInput.placeholder = "A: 06:00-14:30, B: 14:00-22:30, C: 22:00-06:30";
  shiftLabel.append(shiftInput);

  const msg = el("span", "form-message");
  actions.append(save, msg);
  form.append(fields, test, shiftLabel, actions);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = {};
    for (const input of form.querySelectorAll("[data-key]")) {
      const key = input.dataset.key;
      body[key] = input.type === "checkbox" ? input.checked : input.type === "number" ? Number(input.value) : input.value.trim();
    }
    body.features = {
      commerce: false,
      employeeExperience: w.settings.features?.employeeExperience !== false,
    };
    const rawShifts = shiftInput.value.trim();
    if (rawShifts) {
      const parsed = {};
      for (const part of rawShifts.split(",")) {
        const m = part.trim().match(/^([A-Za-z0-9_-]{1,12})\s*:\s*(\d{2}:\d{2})\s*[-–]\s*(\d{2}:\d{2})$/);
        if (!m) {
          msg.textContent = `Invalid shift format "${part.trim()}". Use "A: 06:00-14:30".`;
          msg.className = "form-message";
          return;
        }
        parsed[m[1].toUpperCase()] = [m[2], m[3]];
      }
      body.shiftWindows = parsed;
    }
    try {
      await send("PATCH", `/api/admin/workspaces/${encodeURIComponent(w.slug)}`, body);
      msg.textContent = "Saved.";
      msg.className = "form-success";
      await load();
    } catch (error) {
      msg.textContent = error.message;
      msg.className = "form-message";
    }
  });
  return form;
}

function sandboxBlock(w, sb) {
  const box = el("div", "sandbox");
  const head = el("div", "sandbox-head");
  head.append(el("span", `ws-sandbox ws-${sb.name === "prod" ? "prod" : "dev"}`, sb.name === "prod" ? "Prod" : sb.name), el("span", "text-sm muted", `${formatNumber(sb.events)} events · schema ${sb.schema}`));
  const open = el("a", "btn ghost sm", "Open");
  open.href = `/app/switch?space=${encodeURIComponent(`${w.slug}/${sb.name}`)}&next=${encodeURIComponent("/app")}`;
  head.append(open);
  box.append(head);

  const keys = el("div", "sandbox-line");
  keys.append(el("span", "text-sm font-semibold", "Write keys"));
  const list = el("span", "chips");
  // Keys that share a name are said once with a count, working keys first,
  // and a long list folds: a test workspace can hold dozens.
  const groups = new Map();
  for (const src of sb.sources) {
    const id = `${src.name}|${src.kind}|${src.active}`;
    groups.set(id, { ...src, n: (groups.get(id)?.n ?? 0) + 1 });
  }
  const all = [...groups.values()].sort((a, b) => Number(b.active) - Number(a.active));
  const chip = (g) => pill(`${g.name} · ${g.kind}${g.n > 1 ? ` × ${g.n}` : ""}${g.active ? "" : " · off"}`, g.active ? "grey" : "amber");
  const FIRST = 8;
  list.append(...all.slice(0, FIRST).map(chip));
  if (all.length > FIRST) {
    const more = el("button", "btn ghost sm", `Show all ${all.length}`);
    more.type = "button";
    more.addEventListener("click", () => more.replaceWith(...all.slice(FIRST).map(chip)));
    list.append(more);
  }
  if (!sb.sources.length) list.append(el("span", "text-sm muted", "none"));
  keys.append(list);

  const sites = el("div", "sandbox-line");
  sites.append(el("span", "text-sm font-semibold", "Websites allowed"));
  const chips = el("span", "chips");
  for (const origin of sb.origins) {
    const chip = el("span", "chip");
    chip.append(el("span", "mono", origin));
    const x = el("button", "chip-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", `Remove ${origin}`);
    x.addEventListener("click", async () => {
      try {
        await send("DELETE", `/api/admin/workspaces/${encodeURIComponent(w.slug)}/origins`, { sandbox: sb.name, origin });
        await load();
      } catch (error) {
        message("page-message", error.message);
      }
    });
    chip.append(x);
    chips.append(chip);
  }
  const add = el("form", "inline-add");
  const input = el("input");
  input.type = "text";
  input.placeholder = "https://orbit.example";
  input.setAttribute("aria-label", `Add a website to ${sb.name}`);
  const go = el("button", "secondary sm", "Add");
  go.type = "submit";
  add.append(input, go);
  add.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await send("POST", `/api/admin/workspaces/${encodeURIComponent(w.slug)}/origins`, { sandbox: sb.name, origin: input.value.trim() });
      await load();
    } catch (error) {
      message("page-message", error.message);
    }
  });
  chips.append(add);
  sites.append(chips);
  box.append(keys, sites);
  return box;
}

function membersBlock(w) {
  const wrap = el("div", "");
  const table = el("table");
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["Person", "Role", "Can open profiles", ""]) hr.append(el("th", "", h));
  thead.append(hr);
  const body = el("tbody");
  for (const m of w.members) {
    const row = el("tr");
    const who = el("td");
    who.append(el("div", "font-semibold", m.name || m.login), el("div", "text-xs muted mono", m.login));
    const roleCell = el("td");
    const select = el("select");
    select.setAttribute("aria-label", `Role for ${m.login}`);
    for (const r of ROLES) {
      const option = el("option", "", r);
      option.value = r;
      select.append(option);
    }
    select.value = m.role;
    select.addEventListener("change", () => setRole(w.slug, m.login, select.value));
    roleCell.append(select);
    // Opening one employee's profile: only a platform admin can allow it.
    const accessCell = el("td");
    const access = el("input");
    access.type = "checkbox";
    access.checked = Boolean(m.profileAccess);
    access.disabled = !state.me.platformAdmin;
    access.setAttribute("aria-label", `${m.login} can open individual profiles`);
    access.addEventListener("change", async () => {
      try {
        await send("PUT", "/api/admin/profile-access", { workspace: w.slug, login: m.login, profileAccess: access.checked });
        message("page-message", access.checked ? `${m.login} can now open profiles in ${w.slug}. Every profile they open is in the audit log.` : `${m.login} can no longer open profiles in ${w.slug}.`, true);
      } catch (error) {
        access.checked = !access.checked;
        message("page-message", error.message, false);
      }
    });
    accessCell.append(access);
    const actions = el("td", "row-actions");
    const remove = el("button", "ghost sm", "Remove");
    remove.type = "button";
    remove.addEventListener("click", () => setRole(w.slug, m.login, null));
    actions.append(remove);
    row.append(who, roleCell, accessCell, actions);
    body.append(row);
  }
  if (!w.members.length) {
    const row = el("tr");
    const cell = el("td", "muted", state.me.platformAdmin ? "No members yet. Platform admins can always open it." : "No members yet.");
    cell.colSpan = 3;
    row.append(cell);
    body.append(row);
  }
  table.append(thead, body);
  const tw = el("div", "table-wrap");
  tw.append(table);

  const add = el("form", "inline-add");
  const login = el("input");
  login.type = "text";
  login.placeholder = "login of an existing person";
  login.setAttribute("aria-label", "Login to add");
  const role = el("select");
  role.setAttribute("aria-label", "Role");
  for (const r of ROLES) {
    const option = el("option", "", r);
    option.value = r;
    role.append(option);
  }
  role.value = "editor";
  const go = el("button", "secondary sm", "Add member");
  go.type = "submit";
  add.append(login, role, go);
  add.addEventListener("submit", (event) => {
    event.preventDefault();
    setRole(w.slug, login.value.trim(), role.value);
  });
  wrap.append(tw, add);
  return wrap;
}

async function setRole(workspace, login, role) {
  try {
    await send("PUT", "/api/admin/memberships", { workspace, login, role });
    message("page-message", role ? `${login} is now ${role} in ${workspace}.` : `${login} was removed from ${workspace}.`, true);
    await load();
  } catch (error) {
    message("page-message", error.message);
  }
}

function renderWorkspaces() {
  const cards = state.data.workspaces.map((w) => {
    const card = el("section", "card");
    const head = el("div", "card-head");
    const title = el("div", "card-head-title");
    title.append(el("h2", "", w.name), el("p", "", `${w.slug} · created ${formatDateTime(w.createdAt)}`));
    head.append(title);
    const body = el("div", "card-body admin-grid");
    const left = el("div", "");
    left.append(el("h3", "admin-h3", "Settings"), settingsForm(w));
    const right = el("div", "");
    right.append(el("h3", "admin-h3", "Sandboxes"), ...w.sandboxes.map((sb) => sandboxBlock(w, sb)), el("h3", "admin-h3", "Members"), membersBlock(w));
    body.append(left, right);
    card.append(head, body);
    return card;
  });
  if (!cards.length) cards.push(emptyState("layers", "No workspaces of your own", "Workspaces you own appear here. A platform admin can create one for you or add you to one."));
  $("workspaces").replaceChildren(...cards);
  $("create-card").hidden = !state.me.platformAdmin;
  $("go-create").hidden = $("create-card").hidden || !location.hash.match(/^#?(workspaces)?$/);
  const select = $("audit-ws");
  const current = select.value;
  select.replaceChildren(el("option", "", "All workspaces"), ...state.data.workspaces.map((w) => {
    const option = el("option", "", w.name);
    option.value = w.slug;
    return option;
  }));
  select.firstChild.value = "";
  select.value = current;
}

$("c-name").addEventListener("input", () => {
  if ($("c-slug").dataset.touched) return;
  $("c-slug").value = $("c-name").value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 31);
});
$("c-slug").addEventListener("input", () => { $("c-slug").dataset.touched = "1"; });
$("create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  message("create-message", "Creating… this builds two sandboxes, a few seconds.", true);
  try {
    const answer = await send("POST", "/api/admin/workspaces", {
      name: $("c-name").value.trim(), slug: $("c-slug").value.trim(), timeZone: $("c-tz").value.trim(),
      currency: $("c-currency").value.trim().toUpperCase(), conversion: $("c-conv").value.trim(),
      conversionLabel: $("c-conv-label").value.trim(), retention: Number($("c-retention").value),
      origins: $("c-origins").value.split(",").map((o) => o.trim()).filter(Boolean), allowTest: $("c-test").checked,
    });
    message("create-message", `Created ${answer.slug}.`, true);
    showOnce($("create-keys"), "Write keys", answer.keys.map((k) => [`${k.sandbox} · ${k.kind}`, k.key]));
    await load();
  } catch (error) {
    message("create-message", error.message);
  }
});

// ---------- People ----------

function renderUsers() {
  const users = state.data.users;
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["Person", "Workspaces", "Last signed in", "Status", ""]) hr.append(el("th", "", h));
  thead.append(hr);
  const body = el("tbody");
  for (const u of users) {
    const row = el("tr");
    const who = el("td");
    const name = el("div", "font-semibold", u.name || u.login);
    if (u.platformAdmin) name.append(" ", pill("platform admin", "purple"));
    who.append(name, el("div", "text-xs muted mono", u.login));
    const spaces = el("td");
    const chips = el("span", "chips");
    for (const m of u.memberships) chips.append(pill(`${m.workspace} · ${m.role}`, m.role === "owner" ? "indigo" : m.role === "editor" ? "blue" : "grey"));
    if (!u.memberships.length) chips.append(el("span", "text-sm muted", u.platformAdmin ? "all (admin)" : "none yet"));
    spaces.append(chips);
    const last = el("td", "nowrap", u.lastSignInAt ? formatRelative(u.lastSignInAt) : "never");
    const status = el("td", "nowrap");
    status.append(u.disabled ? pill("disabled", "red") : u.mustChangePassword ? pill("temporary password", "amber") : pill("active", "green"));
    const actions = el("td", "row-actions");
    const self = u.login === state.me.login;
    const reset = el("button", "ghost sm", "New password");
    reset.type = "button";
    reset.addEventListener("click", async () => {
      try {
        const answer = await send("PATCH", `/api/admin/users/${u.id}`, { resetPassword: true });
        showOnce($("user-secret"), `Temporary password for ${u.login}`, [["password", answer.temporaryPassword]]);
        await load();
      } catch (error) {
        message("page-message", error.message);
      }
    });
    const toggle = el("button", "ghost sm", u.disabled ? "Enable" : "Disable");
    toggle.type = "button";
    toggle.disabled = self;
    toggle.addEventListener("click", async () => {
      try {
        await send("PATCH", `/api/admin/users/${u.id}`, { disabled: !u.disabled });
        await load();
      } catch (error) {
        message("page-message", error.message);
      }
    });
    const admin = el("button", "ghost sm", u.platformAdmin ? "Remove admin" : "Make admin");
    admin.type = "button";
    admin.disabled = self;
    admin.addEventListener("click", async () => {
      try {
        await send("PATCH", `/api/admin/users/${u.id}`, { platformAdmin: !u.platformAdmin });
        await load();
      } catch (error) {
        message("page-message", error.message);
      }
    });
    actions.append(reset, toggle, admin);
    row.append(who, spaces, last, status, actions);
    body.append(row);
  }
  $("users-table").replaceChildren(thead, body);
}

$("user-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const answer = await send("POST", "/api/admin/users", { login: $("u-login").value.trim(), name: $("u-name").value.trim(), platformAdmin: $("u-admin").checked });
    message("user-message", `Added ${answer.login}. Now give them a role in a workspace.`, true);
    showOnce($("user-secret"), `Temporary password for ${answer.login}`, [["password", answer.temporaryPassword]]);
    $("u-login").value = "";
    $("u-name").value = "";
    $("u-admin").checked = false;
    await load();
  } catch (error) {
    message("user-message", error.message);
  }
});

// ---------- Audit log ----------

async function loadAudit() {
  const ws = $("audit-ws").value;
  const { entries } = await fetchJson(`/api/admin/audit?limit=200${ws ? `&workspace=${encodeURIComponent(ws)}` : ""}`);
  const thead = el("thead");
  const hr = el("tr");
  for (const h of ["When", "Who", "Where", "What", "Result"]) hr.append(el("th", "", h));
  thead.append(hr);
  const body = el("tbody");
  for (const e of entries) {
    const row = el("tr");
    const when = el("td", "nowrap", formatRelative(e.at));
    when.title = formatDateTime(e.at);
    const where = el("td", "nowrap", e.workspace ? `${e.workspace} · ${e.sandbox}` : "—");
    const what = el("td");
    what.append(el("span", "mono text-sm", `${e.method} ${e.path}`));
    const result = el("td");
    result.append(pill(String(e.status), e.status < 300 ? "green" : e.status < 500 ? "amber" : "red"));
    row.append(when, el("td", "mono text-sm", e.login), where, what, result);
    body.append(row);
  }
  if (!entries.length) {
    const row = el("tr");
    const cell = el("td", "empty", "No changes recorded yet.");
    cell.colSpan = 5;
    row.append(cell);
    body.append(row);
  }
  $("audit-table").replaceChildren(thead, body);
}
$("audit-ws").addEventListener("change", () => loadAudit().catch((e) => message("page-message", e.message)));

// ---------- My account ----------

$("account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("a-next").value !== $("a-again").value) return message("account-message", "The two new passwords don't match.");
  try {
    await send("POST", "/api/account/password", { current: $("a-current").value, next: $("a-next").value });
    for (const id of ["a-current", "a-next", "a-again"]) $(id).value = "";
    message("account-message", "Password changed.", true);
    if (state.session?.user?.mustChangePassword) location.assign("/app");
  } catch (error) {
    message("account-message", error.message);
  }
});

// ---------- Start ----------

async function load() {
  state.data = await fetchJson("/api/admin/overview");
  state.me = state.data.me;
  renderWorkspaces();
  if (state.me.platformAdmin) renderUsers();
}

async function start() {
  state.session = await fetchJson("/api/session");
  await load();
  setLive(true, "Admin");
  buildMenu();
  if (state.session.user?.mustChangePassword) {
    $("account-sub").textContent = "You signed in with a temporary password. Choose your own to carry on.";
    showView("account");
  } else {
    showView(location.hash.slice(1));
  }
  window.addEventListener("hashchange", () => showView(location.hash.slice(1)));
}

start().catch((error) => message("page-message", error.message));
