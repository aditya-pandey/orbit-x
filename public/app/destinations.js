// orbit experience Destinations: signed webhooks notified when people enter or exit Cohorts
// audiences. Owners create them and choose what they receive; editors can
// test and pause. Built with textContent only; secrets are shown once.

import { setSidebarMenu } from "/app/shell.js";
import { el, pill, formatNumber, formatRelative, fetchJson, copyButton, pollForever } from "/app/console.js";

const $ = (id) => document.getElementById(id);
const wantedAudience = new URLSearchParams(location.search).get("audience");
const openHistory = new Set();
const state = { session: null, data: null };

async function send(method, url, body) {
  const response = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error?.message ?? `HTTP ${response.status}`);
  return answer;
}
const say = (node, text, ok = false) => {
  node.textContent = text;
  node.className = ok ? "form-success" : "form-message";
};
const isOwner = () => state.session?.role === "owner" || state.session?.role === "admin";
const canEdit = () => state.session?.role !== "viewer";

// A button that needs a second click within a few seconds.
function confirmButton(label, warning, className, action) {
  let armed = false;
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      b.textContent = warning;
      setTimeout(() => { armed = false; b.textContent = label; }, 4000);
      return;
    }
    b.disabled = true;
    try {
      await action();
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

const VERIFY = (secret) => `// Node.js: verify a webhook delivery really came from orbit experience.
import { createHmac, timingSafeEqual } from "node:crypto";

const SECRET = "${secret}"; // keep it in your server's settings, not in code

function fromOrbit(rawBody, headers) {
  const ts = headers["x-orbit-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // older than 5 minutes
  const expected = "v1=" + createHmac("sha256", SECRET).update(ts + "." + rawBody).digest("hex");
  const given = String(headers["x-orbit-signature"] ?? "");
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
// Each change has an "id": if one arrives twice (after a retry), skip it.`;

function showSecret(name, secret) {
  const panel = el("div", "card-body secret-card");
  const row = el("div", "secret-row");
  row.append(el("span", "text-sm font-semibold", `Signing secret for "${name}" (shown once)`), copyButton(secret));
  const secretBox = el("div", "secret");
  secretBox.append(row);
  const close = el("button", "ghost sm", "I've saved it");
  close.type = "button";
  close.addEventListener("click", () => $("secret-panel").replaceChildren());
  panel.append(secretBox, el("p", "text-sm muted", "Your receiver uses it to check each delivery's X-Orbit-Signature header:"), el("pre", "snippet mono", VERIFY(secret)), close);
  $("secret-panel").replaceChildren(panel);
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderAttributePicker() {
  const known = state.data.knownAttributes;
  const box = $("d-attrs");
  if (box.dataset.filled === known.join(",")) return; // keep ticks across refreshes
  box.dataset.filled = known.join(",");
  box.replaceChildren(...known.map((name) => {
    const label = el("label", "chip chk-chip");
    const input = el("input");
    input.type = "checkbox";
    input.value = name;
    label.append(input, el("span", "mono", name));
    return label;
  }));
  if (!known.length) box.append(el("span", "text-sm muted", "No profile attributes in this sandbox yet."));
}

$("new-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const attributes = [...$("d-attrs").querySelectorAll("input:checked")].map((i) => i.value);
  try {
    const name = $("d-name").value.trim();
    const answer = await send("POST", "/api/destinations", { name, url: $("d-url").value.trim(), attributes });
    say($("new-message"), `Created "${name}". Now link audiences to it below.`, true);
    $("d-name").value = "";
    $("d-url").value = "";
    showSecret(name, answer.secret);
    await refresh();
  } catch (error) {
    say($("new-message"), error.message);
  }
});

function statusPill(d) {
  if (!d.active) return pill("Paused", "amber");
  if (d.failures) return pill(`Failing · retry ${d.nextAttemptAt ? formatRelative(d.nextAttemptAt) : "soon"}`, "red");
  if (d.waiting) return pill(`${formatNumber(d.waiting)} waiting`, "blue");
  return pill("Up to date", "green");
}

async function renderHistory(d, box) {
  const { deliveries } = await fetchJson(`/api/destinations/${d.id}/deliveries`);
  const table = el("table");
  const head = el("tr");
  for (const h of ["When", "What", "Result", "Time"]) head.append(el("th", h === "Time" ? "num" : "", h));
  table.append(el("thead"), el("tbody"));
  table.tHead.append(head);
  for (const x of deliveries) {
    const r = el("tr");
    const result = x.ok ? pill(`OK ${x.status}`, "green") : pill(x.error ?? "failed", "red");
    const what = x.kind === "test" ? "Test" : `${formatNumber(x.changes)} change${x.changes === 1 ? "" : "s"}`;
    const resultCell = el("td");
    resultCell.append(result);
    r.append(el("td", "nowrap", formatRelative(x.at)), el("td", "", what), resultCell, el("td", "num", `${x.ms} ms`));
    table.tBodies[0].append(r);
  }
  if (!deliveries.length) box.replaceChildren(el("p", "text-sm muted", "Nothing sent yet."));
  else {
    const wrap = el("div", "table-wrap");
    wrap.append(table);
    box.replaceChildren(wrap);
  }
}

function destinationCard(d) {
  const card = el("section", `card destination${d.active ? "" : " is-off"}`);
  const head = el("div", "card-head");
  const title = el("div", "card-head-title");
  const h = el("h2", "", d.name);
  h.append(" ", statusPill(d));
  title.append(h, el("p", "mono text-xs", d.url));
  head.append(title);
  const body = el("div", "card-body destination-body");
  const msg = el("span", "form-message");
  msg.setAttribute("aria-live", "polite");
  const act = async (fn, done) => {
    try {
      const result = await fn();
      if (done) say(msg, done(result), true);
      await refresh();
    } catch (error) {
      say(msg, error.message);
    }
  };

  // Audiences linked to it.
  const chips = el("div", "chips");
  for (const a of d.audiences) {
    const chip = el("span", "chip");
    chip.append(el("span", "", `${a.name} · ${formatNumber(a.size)}`));
    if (isOwner()) {
      const x = el("button", "chip-x", "×");
      x.type = "button";
      x.setAttribute("aria-label", `Stop sending ${a.name}`);
      x.addEventListener("click", () => act(() => send("DELETE", `/api/destinations/${d.id}/audiences/${a.id}`)));
      chip.append(x);
    }
    chips.append(chip);
  }
  if (!d.audiences.length) chips.append(el("span", "text-sm muted", "No audiences yet: nothing is sent."));
  body.append(el("div", "text-sm font-semibold", "Audiences it hears about"), chips);
  if (isOwner()) {
    const linked = new Set(d.audiences.map((a) => a.id));
    const free = state.data.audiences.filter((a) => !linked.has(a.id));
    if (free.length) {
      const form = el("form", "inline-add");
      const select = el("select");
      select.setAttribute("aria-label", `Audience to send to ${d.name}`);
      for (const a of free) {
        const o = el("option", "", a.name);
        o.value = a.id;
        select.append(o);
      }
      if (wantedAudience && free.some((a) => a.id === wantedAudience)) select.value = wantedAudience;
      const add = el("button", "secondary sm", "Add audience");
      add.type = "submit";
      form.append(select, add);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        act(() => send("POST", `/api/destinations/${d.id}/audiences`, { segmentId: select.value }),
          (r) => `Linked. ${formatNumber(r.queued)} people already in it are on their way as "entered".`);
      });
      body.append(form);
    }
  }
  body.append(el("p", "text-sm muted", d.attributes.length ? `Each person comes with: ${d.attributes.join(", ")}.` : "Each person comes with their ID and customer ID only."));

  const last = d.lastDelivery;
  if (last) {
    body.append(el("p", "text-sm", last.ok
      ? `Last sent ${formatRelative(last.at)}: ${last.kind === "test" ? "a test" : `${formatNumber(last.changes)} change(s)`}, answered ${last.status}.`
      : `Last try ${formatRelative(last.at)} failed: ${last.error}.`));
  }

  const actions = el("div", "builder-actions");
  if (canEdit()) {
    const test = el("button", "secondary sm", "Send a test");
    test.type = "button";
    test.addEventListener("click", () => act(() => send("POST", `/api/destinations/${d.id}/test`),
      (r) => (r.ok ? `Test delivered: answered ${r.status} in ${r.ms} ms.` : `Test failed: ${r.error}.`)));
    const toggle = el("button", "ghost sm", d.active ? "Pause" : "Resume");
    toggle.type = "button";
    toggle.addEventListener("click", () => act(() => send("PATCH", `/api/destinations/${d.id}`, { active: !d.active })));
    actions.append(test, toggle);
  }
  const historyButton = el("button", "ghost sm", openHistory.has(d.id) ? "Hide deliveries" : "Deliveries");
  historyButton.type = "button";
  const historyBox = el("div", "delivery-history");
  historyButton.addEventListener("click", () => {
    if (openHistory.has(d.id)) openHistory.delete(d.id);
    else openHistory.add(d.id);
    refresh();
  });
  actions.append(historyButton);
  if (isOwner()) {
    actions.append(
      confirmButton("New secret", "The old one stops at once. Click again", "ghost sm", () => act(async () => {
        const r = await send("POST", `/api/destinations/${d.id}/secret`);
        showSecret(d.name, r.secret);
      })),
      confirmButton("Delete", "Deletes it and anything waiting. Click again", "danger-outline sm", () => act(() => send("DELETE", `/api/destinations/${d.id}`))),
    );
  }
  actions.append(msg);
  body.append(actions);
  if (openHistory.has(d.id)) {
    body.append(historyBox);
    renderHistory(d, historyBox).catch((error) => say(msg, error.message));
  }
  card.append(head, body);
  return card;
}

async function refresh() {
  state.data = await fetchJson("/api/destinations");
  renderAttributePicker();
  const cards = state.data.destinations.map(destinationCard);
  if (!cards.length) cards.push(el("p", "empty", "No destinations yet."));
  // Keep a half-typed audience choice: skip redrawing while one has focus.
  if ($("destinations").contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
  $("destinations").replaceChildren(...cards);
}

async function start() {
  state.session = await fetchJson("/api/session");
  setSidebarMenu([
    { label: "Activation", items: [
      { id: "destinations", label: "Destinations", icon: "send", active: true },
      { id: "audiences", label: "Cohorts", icon: "layers", href: "/app/cohorts" },
      { id: "decide", label: "Nudges", icon: "sparkles", href: "/app/nudges" },
      { id: "journeys", label: "Loops", icon: "journey", href: "/app/loops" },
      { id: "overview", label: "Overview", icon: "home", href: "/app" },
    ] },
  ]);
  if (!isOwner()) {
    $("new-form").querySelectorAll("input, button").forEach((n) => { n.disabled = true; });
    say($("new-message"), "Only workspace owners can add webhook destinations.");
  }
  if (wantedAudience) {
    const name = (await fetchJson("/api/destinations")).audiences.find((a) => a.id === wantedAudience)?.name;
    if (name) say($("page-message"), `To send "${name}", choose "Add audience" on a destination below (or create one first).`, true);
  }
  pollForever(refresh, 5000);
}

start().catch((error) => say($("page-message"), error.message));
