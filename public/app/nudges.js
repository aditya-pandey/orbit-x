// Nudges product console: placement stacks, 4-step shift-aware wizard, reach forecast, live preview, and decision simulator.

import { GROUPS, PRODUCTS, setActiveMenu, setSidebarMenu } from "/app/shell.js";
import { el, fetchJson, formatNumber, icon, pill, pollForever, renderKpis } from "/app/console.js";

const POLL_INTERVAL_MS = 5000;
const STEPS = ["Placement", "Cohort", "Copy & rules", "Priority"];
const KEY_PATTERN = /^[a-z0-9-]{1,40}$/;
const LINK_PATTERN = /^(#[a-z0-9-]+|\/[a-zA-Z0-9/_.?=&-]+)$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const $ = (id) => document.getElementById(id);

const state = {
  offers: [],
  placements: [],
  segments: [],
  shiftWindows: {},
  listSnapshot: "",
  wizardOpen: false,
  editing: null,
  step: 0,
  furthest: 0,
  nameTouched: false,
  draft: null,
};

const ranks = (a, b) => (b.priority - a.priority) || a.name.localeCompare(b.name);
const placementByKey = (key) => state.placements.find((p) => p.key === key);
const segmentById = (id) => state.segments.find((s) => s.id === id);

async function sendJson(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error?.message ?? `HTTP ${res.status}`);
  return answer;
}

function buildSidebar() {
  setSidebarMenu(
    [
      {
        label: "Nudges",
        items: [
          { id: "all-spots", label: "All placements", icon: "sparkles", badge: state.offers.filter((o) => o.active).length, active: true },
          { id: "new-nudge", label: "Create nudge", icon: "plus" },
          { id: "simulator-link", label: "Decision simulator", icon: "search" },
        ],
      },
      {
        label: "Spots",
        items: state.placements.map((p) => ({
          id: `spot-${p.key}`,
          label: p.name,
          icon: "layers",
          badge: state.offers.filter((o) => o.placement === p.key && o.active).length,
        })),
      },
      {
        label: "Workspace",
        items: [{ id: "overview", label: "Overview", icon: "home", href: "/app" }],
      },
      ...GROUPS.map((g) => ({
        label: g,
        items: PRODUCTS.filter((p) => p.group === g && p.slug !== "nudges").map((p) => ({
          id: p.slug,
          label: p.name,
          icon: p.icon,
          href: p.path,
        })),
      })),
    ],
    (id) => {
      setActiveMenu(id);
      if (id === "new-nudge") return openWizard({});
      if (id === "simulator-link") return $("simulator").scrollIntoView({ behavior: "smooth" });
      if (id === "all-spots") return window.scrollTo({ top: 0, behavior: "smooth" });
      if (id.startsWith("spot-")) return $(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
  );
}

function renderStats() {
  const liveCount = state.offers.filter((o) => o.active).length;
  const impressions = state.offers.reduce((s, o) => s + (o.impressions ?? 0), 0);
  const clicks = state.offers.reduce((s, o) => s + (o.clicks ?? 0), 0);
  const ctr = impressions ? `${Math.round((clicks / impressions) * 1000) / 10}%` : "0%";
  renderKpis($("stats"), [
    { label: "Live nudges", value: liveCount, hint: `${state.offers.length} total across ${state.placements.length} spots`, iconName: "sparkles" },
    { label: "Shown (30d)", value: impressions, hint: "Real traffic impressions", iconName: "eye" },
    { label: "Clicks (30d)", value: clicks, hint: "Real CTA clicks", iconName: "mouse" },
    { label: "Click-through rate", value: ctr, hint: "Across active placements", iconName: "chart" },
  ]);
}

function confirmButton(label, url) {
  let armed = false;
  const btn = el("button", "ghost sm", label);
  btn.type = "button";
  btn.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      btn.textContent = "Confirm";
      setTimeout(() => {
        armed = false;
        btn.textContent = label;
      }, 3500);
      return;
    }
    btn.disabled = true;
    await fetch(url, { method: "DELETE" });
    await refresh(true);
  });
  return btn;
}

function ctrCell(offer) {
  const rate = offer.impressions ? Math.round((offer.clicks / offer.impressions) * 1000) / 10 : 0;
  return el("td", "num", `${rate}%`);
}

function offerRow(offer, rank) {
  const row = el("tr");
  if (!offer.active) row.className = "is-paused";

  const name = el("td");
  name.append(el("div", "font-semibold", offer.name), el("div", "text-xs muted", offer.headline));
  if (offer.quietDuringShift) name.append(pill("Shift-aware", "blue"));

  const cohort = el("td", "nowrap");
  cohort.append(offer.segmentName ? pill(offer.segmentName, "indigo") : pill("Everyone (fallback)", "grey"));

  const status = el("td", "nowrap");
  status.append(offer.active ? pill(`Live · #${rank}`, "green") : pill("Paused", "amber"));

  const actions = el("td", "nowrap row-actions");
  const edit = el("button", "secondary sm", "Edit");
  edit.type = "button";
  edit.addEventListener("click", () => openWizard({ offer }));
  const toggle = el("button", "ghost sm", offer.active ? "Pause" : "Go live");
  toggle.type = "button";
  toggle.addEventListener("click", async () => {
    toggle.disabled = true;
    try {
      await sendJson("PATCH", `/api/offers/${offer.id}`, { active: !offer.active });
      await refresh(true);
    } catch (err) {
      toggle.disabled = false;
      toggle.textContent = err.message;
    }
  });
  actions.append(edit, toggle);
  if (!offer.active) actions.append(confirmButton("Delete", `/api/offers/${offer.id}`));

  row.append(
    name,
    cohort,
    el("td", "num", String(offer.priority)),
    status,
    el("td", "num", formatNumber(offer.impressions)),
    el("td", "num", formatNumber(offer.clicks)),
    ctrCell(offer),
    actions,
  );
  return row;
}

function placementCard(placement, offers) {
  const card = el("section", "card");
  card.id = `spot-${placement.key}`;

  const head = el("div", "card-head");
  const title = el("div", "card-head-title");
  title.append(el("h2", "", placement.name), el("p", "", placement.description || "In-app placement spot"));
  const tools = el("div", "card-tools");
  tools.append(el("span", "pill tone-purple mono", placement.key));
  if (placement.pageUrl) {
    const open = el("a", "btn ghost sm", "Open page");
    open.href = placement.pageUrl;
    open.target = "_blank";
    open.rel = "noopener";
    tools.append(open);
  }
  const add = el("button", "secondary sm", "New nudge here");
  add.type = "button";
  add.addEventListener("click", () => openWizard({ placement: placement.key }));
  tools.append(add);
  head.append(title, tools);
  card.append(head);

  if (!offers.length) {
    tools.append(confirmButton("Delete spot", `/api/placements/${placement.key}`));
    card.append(el("p", "empty", "No nudges here yet. Users see the app's default state."));
    return card;
  }

  const table = el("table");
  const headRow = el("tr");
  for (const [label, cls] of [["Nudge", ""], ["Cohort", ""], ["Priority", "num"], ["Status", ""], ["Shown", "num"], ["Clicks", "num"], ["CTR", "num"], ["", ""]]) {
    headRow.append(el("th", cls, label));
  }
  const thead = el("thead");
  thead.append(headRow);
  const body = el("tbody");
  let rank = 0;
  for (const o of [...offers].sort((a, b) => Number(b.active) - Number(a.active) || ranks(a, b))) {
    if (o.active) rank += 1;
    body.append(offerRow(o, rank));
  }
  table.append(thead, body);
  const wrap = el("div", "table-wrap");
  wrap.append(table);
  card.append(wrap);

  if (!placement.hasFallback) {
    card.append(el("p", "card-note", "No fallback nudge set: people outside targeted cohorts see the default UI."));
  }
  return card;
}

function renderList(report) {
  renderStats();
  const keys = new Set(state.placements.map((p) => p.key));
  for (const o of state.offers) {
    if (!keys.has(o.placement)) {
      keys.add(o.placement);
      state.placements.push({ key: o.placement, name: o.placement, description: "", pageUrl: null, activeOffers: 0, hasFallback: false });
    }
  }
  const cards = state.placements.map((p) => placementCard(p, state.offers.filter((o) => o.placement === p.key)));
  const range = el("p", "text-xs muted list-range", `Metrics from ${report.from} to ${report.to} · real traffic`);
  $("placements-list").replaceChildren(range, ...cards);

  const select = $("try-placement");
  const cur = select.value;
  select.replaceChildren(...state.placements.map((p) => {
    const opt = el("option", "", p.name);
    opt.value = p.key;
    return opt;
  }));
  if (cur && keys.has(cur)) select.value = cur;
}

async function refresh(force = false) {
  const [offersData, placementsData, sessionData] = await Promise.all([
    fetchJson("/api/offers"),
    fetchJson("/api/placements"),
    fetchJson("/api/session"),
  ]);
  state.offers = offersData.offers ?? [];
  state.placements = placementsData.placements ?? [];
  state.shiftWindows = sessionData?.workspace?.shiftWindows ?? {};

  const shiftHint = $("shift-windows-hint");
  if (shiftHint) {
    const entries = Object.entries(state.shiftWindows).map(([k, v]) => `${k}: ${v[0]}–${v[1]}`);
    shiftHint.textContent = entries.length ? `(${entries.join(", ")})` : "(no shift windows configured)";
  }

  const snap = JSON.stringify([state.offers, state.placements, state.shiftWindows]);
  if (!force && snap === state.listSnapshot) return;
  const first = state.listSnapshot === "";
  state.listSnapshot = snap;
  renderList(offersData);
  if (first || force) buildSidebar();
}

function emptyDraft() {
  return { placement: null, segmentId: undefined, headline: "", body: "", ctaLabel: "", ctaTarget: "", name: "", priority: null, cap: "", quiet: false };
}

async function openWizard({ offer = null, placement = null }) {
  state.segments = (await fetchJson("/api/segments")).segments;
  state.editing = offer;
  state.nameTouched = Boolean(offer);
  state.draft = offer
    ? {
        placement: offer.placement,
        segmentId: offer.segmentId ?? null,
        headline: offer.headline,
        body: offer.body,
        ctaLabel: offer.ctaLabel,
        ctaTarget: offer.ctaTarget,
        name: offer.name,
        priority: offer.priority,
        cap: offer.maxImpressions7d ? String(offer.maxImpressions7d) : "",
        quiet: Boolean(offer.quietDuringShift),
      }
    : { ...emptyDraft(), placement };
  state.step = offer ? 2 : placement ? 1 : 0;
  state.furthest = offer ? 3 : state.step;
  $("wizard-h").textContent = offer ? `Edit "${offer.name}"` : "New nudge";
  $("wizard-sub").textContent = offer
    ? "Updates take effect immediately for live nudges."
    : "Four short steps. Save as draft to preview safely inside the app.";
  for (const [id, key] of [["f-headline", "headline"], ["f-body", "body"], ["f-cta-label", "ctaLabel"], ["f-cta-target", "ctaTarget"], ["f-name", "name"]]) {
    $(id).value = state.draft[key];
  }
  $("f-cap").value = state.draft.cap;
  $("f-quiet").checked = state.draft.quiet;
  $("audience-filter").value = "";
  $("wizard-message").textContent = "";
  $("wizard-message").className = "form-message";
  state.wizardOpen = true;
  $("wizard").hidden = false;
  renderWizard();
  $("wizard").scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeWizard() {
  state.wizardOpen = false;
  $("wizard").hidden = true;
}

function renderSteps() {
  $("wizard-steps").replaceChildren(...STEPS.map((label, i) => {
    const li = el("li");
    const btn = el("button", "wizard-step");
    btn.type = "button";
    btn.append(el("span", "wizard-step-num", i < state.step || (state.editing && i !== state.step) ? "✓" : String(i + 1)), el("span", "", label));
    if (i === state.step) btn.setAttribute("aria-current", "step");
    btn.disabled = i > state.furthest;
    btn.addEventListener("click", () => goTo(i));
    li.append(btn);
    return li;
  }));
}

function choice(selected, title, lines, onPick) {
  const btn = el("button", "choice");
  btn.type = "button";
  btn.setAttribute("role", "radio");
  btn.setAttribute("aria-checked", String(selected));
  btn.append(el("strong", "", title));
  for (const [text, cls] of lines) if (text) btn.append(el("span", cls ?? "text-xs muted", text));
  btn.addEventListener("click", onPick);
  return btn;
}

function renderPlacementChoices() {
  $("placement-choices").replaceChildren(...state.placements.map((p) => choice(
    state.draft.placement === p.key,
    p.name,
    [
      [p.description],
      [`${p.activeOffers} live · ${formatNumber(p.impressions30d ?? 0)} shown (30d)`, "text-xs choice-meta"],
      [p.hasFallback ? "" : "No fallback nudge yet", "text-xs choice-warn"],
    ],
    () => {
      state.draft.placement = p.key;
      renderWizard();
    },
  )));
}

function renderAudienceChoices() {
  const filter = $("audience-filter").value.trim().toLowerCase();
  const segs = state.segments.filter((s) => !filter || s.name.toLowerCase().includes(filter) || (s.description ?? "").toLowerCase().includes(filter));
  const pick = (id) => () => {
    state.draft.segmentId = id;
    renderWizard();
  };
  const items = [];
  if (!filter || "everyone".includes(filter)) {
    items.push(choice(state.draft.segmentId === null, "Everyone", [["Default fallback shown to anyone reaching this spot."], ["Fallback", "text-xs choice-meta"]], pick(null)));
  }
  for (const s of segs) {
    items.push(choice(state.draft.segmentId === s.id, s.name, [[s.description], [`${formatNumber(s.size)} qualifying people`, "text-xs choice-meta"]], pick(s.id)));
  }
  if (!items.length) items.push(el("p", "text-sm muted", "No matching cohorts. Create one in Cohorts."));
  $("audience-choices").replaceChildren(...items);
}

function rivals() {
  return state.offers
    .filter((o) => o.active && o.placement === state.draft.placement && o.id !== state.editing?.id)
    .sort(ranks);
}

function priorityForSlot(list, i) {
  const above = list[i - 1];
  const below = list[i];
  if (!above && !below) return state.draft.segmentId === null ? 0 : 50;
  if (!above) return Math.min(1000, below.priority + 10);
  if (!below) return Math.max(0, above.priority - 10);
  return Math.floor((above.priority + below.priority) / 2);
}

function suggestedPriority() {
  const list = rivals();
  if (state.draft.segmentId === null) return priorityForSlot(list, list.length);
  const firstFallback = list.findIndex((o) => !o.segmentName);
  return priorityForSlot(list, firstFallback === -1 ? list.length : firstFallback);
}

function renderRankList() {
  const list = rivals();
  const d = state.draft;
  const mine = { name: d.name || "This nudge", priority: d.priority };
  const pos = list.filter((o) => ranks(o, mine) < 0).length;
  const rows = [];
  const yours = el("li", "rank-row is-yours");
  const seg = d.segmentId ? segmentById(d.segmentId) : null;
  yours.append(
    el("span", "rank-num", `#${pos + 1}`),
    el("span", "rank-name", `${mine.name} (this nudge)`),
    pill(seg ? seg.name : "Everyone", seg ? "indigo" : "grey"),
    el("span", "rank-priority mono", String(d.priority)),
  );
  for (let i = 0; i <= list.length; i++) {
    if (i === pos) rows.push(yours);
    else {
      const slot = el("li", "rank-slot");
      const move = el("button", "ghost sm", i === 0 ? "Move to top" : i === list.length ? "Move to bottom" : "Move here");
      move.type = "button";
      move.addEventListener("click", () => {
        state.draft.priority = priorityForSlot(list, i);
        renderWizard();
      });
      slot.append(move);
      rows.push(slot);
    }
    const r = list[i];
    if (r) {
      const row = el("li", "rank-row");
      const n = i < pos ? i + 1 : i + 2;
      row.append(
        el("span", "rank-num", `#${n}`),
        el("span", "rank-name", r.name),
        pill(r.segmentName ?? "Everyone", r.segmentName ? "indigo" : "grey"),
        el("span", "rank-priority mono", String(r.priority)),
      );
      rows.push(row);
    }
  }
  if (!list.length) rows.push(el("li", "text-sm muted", "Only live nudge in this spot."));
  $("rank-list").replaceChildren(...rows);
}

function renderPreview() {
  const d = state.draft;
  const placement = d.placement ? placementByKey(d.placement) : null;
  $("preview-where").textContent = placement ? placement.name : "Pick a spot";
  $("preview-headline").textContent = d.headline || "Your headline";
  $("preview-body").textContent = d.body || "Supporting nudge message.";
  $("preview-cta").textContent = d.ctaLabel || "Action";
  $("preview").classList.toggle("is-wide", Boolean(placement && /banner|home/.test(placement.key)));

  const live = $("preview-live");
  const hint = $("preview-live-hint");
  const id = state.editing?.id;
  if (id && placement?.pageUrl) {
    const url = new URL(placement.pageUrl);
    url.hash = `orbit-preview=${id}`;
    live.href = url.toString();
    live.hidden = false;
    hint.hidden = true;
  } else {
    live.hidden = true;
    hint.hidden = false;
    hint.textContent = !id ? "Save as draft to launch #orbit-preview on the live page." : "Add a page URL on this spot to open live preview.";
  }
}

function ordinal(n) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function renderSummary() {
  const d = state.draft;
  const placement = d.placement ? placementByKey(d.placement) : null;
  const seg = d.segmentId ? segmentById(d.segmentId) : null;
  const parts = [d.headline ? `Show "${d.headline}"` : "Show this nudge"];
  if (placement) parts.push(`in ${placement.name}`);
  if (d.segmentId !== undefined) parts.push(seg ? `to ${seg.name} (${formatNumber(seg.size)})` : "to everyone as fallback");
  if (d.priority !== null && placement) {
    const list = rivals();
    const pos = list.filter((o) => ranks(o, { name: d.name || "This nudge", priority: d.priority }) < 0).length + 1;
    parts.push(`ranked ${ordinal(pos)} of ${list.length + 1}`);
  }
  if (d.quiet) parts.push("suppressed during active shifts");
  parts.push(d.cap ? `capped at ${d.cap}/week` : "uncapped");
  $("summary").textContent = `${parts.join(", ")}.`;
}

let forecastTimer = null;
function scheduleForecast() {
  clearTimeout(forecastTimer);
  const d = state.draft;
  if (!d.placement || d.segmentId === undefined) return;
  forecastTimer = setTimeout(async () => {
    const q = new URLSearchParams({ placement: d.placement, priority: String(d.priority ?? suggestedPriority()), name: d.name || "This nudge" });
    if (d.segmentId) q.set("segmentId", d.segmentId);
    if (state.editing) q.set("excludeOfferId", state.editing.id);
    try {
      renderForecast(await fetchJson(`/api/offers/forecast?${q}`));
    } catch (err) {
      $("forecast").replaceChildren(el("p", "text-sm form-message", err.message));
    }
  }, 250);
}

function renderForecast(f) {
  const box = $("forecast");
  const seg = state.draft.segmentId ? segmentById(state.draft.segmentId) : null;
  const who = seg ? `in ${seg.name}` : "with a profile";
  const share = f.audience === 0 ? 0 : Math.round((f.wouldSee / f.audience) * 100);
  const big = el("div", "forecast-big");
  big.append(el("strong", "", formatNumber(f.wouldSee)), el("span", "", ` of ${formatNumber(f.audience)} people ${who}`));
  const track = el("div", "forecast-track");
  const fill = el("div", "forecast-fill");
  fill.style.width = `${share}%`;
  track.append(fill);
  const items = [big, track];
  if (f.audience === 0) items.push(el("p", "text-sm muted", "Nobody is in this cohort yet."));
  else if (!f.lostTo.length) items.push(el("p", "text-sm muted", "No higher-priority nudge competes for them."));
  else {
    const list = el("ul", "forecast-list");
    for (const r of f.lostTo) list.append(el("li", "", `${formatNumber(r.people)} see "${r.name}" first (priority ${r.priority})`));
    items.push(list);
  }
  box.replaceChildren(...items);
}

function renderNav() {
  const last = state.step === STEPS.length - 1;
  $("wizard-back").hidden = state.step === 0;
  const live = state.editing?.active;
  $("wizard-next").textContent = !last ? "Next" : live ? "Save changes" : "Publish nudge";
  $("wizard-draft").hidden = !last || Boolean(live);
  $("wizard-draft").textContent = state.editing ? "Save draft" : "Save as draft";
}

function renderWizard() {
  for (const p of document.querySelectorAll(".wizard-panel")) p.hidden = Number(p.dataset.step) !== state.step;
  if (state.draft.priority === null && state.draft.placement && state.draft.segmentId !== undefined) {
    state.draft.priority = suggestedPriority();
  }
  $("f-priority").value = state.draft.priority ?? "";
  renderSteps();
  renderPlacementChoices();
  renderAudienceChoices();
  if (state.step === 3) renderRankList();
  renderPreview();
  renderSummary();
  renderNav();
  for (const c of document.querySelectorAll(".counter")) {
    const input = $(c.dataset.for);
    c.textContent = `${input.value.length}/${input.maxLength}`;
  }
  scheduleForecast();
}

function problemOn(step) {
  const d = state.draft;
  if (step === 0 && !d.placement) return "Pick a placement first.";
  if (step === 1 && d.segmentId === undefined) return "Pick a cohort, or Everyone.";
  if (step === 2) {
    if (!d.headline.trim()) return "Add a headline.";
    if (!d.body.trim()) return "Add supporting text.";
    if (!d.ctaLabel.trim()) return "Add a button label.";
    if (!LINK_PATTERN.test(d.ctaTarget)) return "Action target must start with / (route) or # (anchor).";
    if (!d.name.trim()) return "Name this nudge.";
    if (state.offers.some((o) => o.name === d.name.trim() && o.id !== state.editing?.id)) return `Another nudge is already named "${d.name.trim()}".`;
  }
  if (step === 3 && !(Number.isInteger(d.priority) && d.priority >= 0 && d.priority <= 1000)) return "Priority must be between 0 and 1000.";
  return "";
}

function showMessage(text, ok = false) {
  $("wizard-message").textContent = text;
  $("wizard-message").className = ok ? "form-success" : "form-message";
}

function goTo(step) {
  for (let s = 0; s < step; s++) {
    const prob = problemOn(s);
    if (prob) {
      state.step = s;
      showMessage(prob);
      renderWizard();
      return;
    }
  }
  showMessage("");
  state.step = step;
  state.furthest = Math.max(state.furthest, step);
  renderWizard();
}

function flash(text) {
  const b = $("flash-banner");
  b.textContent = text;
  b.hidden = false;
  setTimeout(() => { b.hidden = true; }, 5000);
}

async function save(active) {
  for (let s = 0; s < STEPS.length; s++) {
    const prob = problemOn(s);
    if (prob) {
      state.step = s;
      renderWizard();
      showMessage(prob);
      return;
    }
  }
  const d = state.draft;
  const body = {
    name: d.name.trim(),
    active,
    placement: d.placement,
    segmentId: d.segmentId,
    priority: d.priority,
    headline: d.headline.trim(),
    body: d.body.trim(),
    ctaLabel: d.ctaLabel.trim(),
    ctaTarget: d.ctaTarget.trim(),
    maxImpressions7d: d.cap ? Number(d.cap) : null,
    quietDuringShift: d.quiet,
  };
  const buttons = [$("wizard-next"), $("wizard-draft")];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    let id = state.editing?.id;
    if (id) await sendJson("PUT", `/api/offers/${id}`, body);
    else id = (await sendJson("POST", "/api/offers", body)).id;
    await refresh(true);
    if (active) {
      closeWizard();
      flash(`"${body.name}" is live in ${placementByKey(body.placement)?.name ?? body.placement}.`);
    } else {
      state.editing = state.offers.find((o) => o.id === id) ?? { id, active: false };
      $("wizard-h").textContent = `Edit "${body.name}"`;
      renderWizard();
      showMessage("Saved as draft. Preview using #orbit-preview on the live app before publishing.", true);
    }
  } catch (err) {
    showMessage(err.message);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}

for (const [id, key] of [["f-headline", "headline"], ["f-body", "body"], ["f-cta-label", "ctaLabel"], ["f-cta-target", "ctaTarget"], ["f-name", "name"]]) {
  $(id).addEventListener("input", () => {
    state.draft[key] = $(id).value;
    if (id === "f-name") state.nameTouched = true;
    else if (id === "f-headline" && !state.nameTouched) {
      state.draft.name = $(id).value.slice(0, 60);
      $("f-name").value = state.draft.name;
    }
    const c = document.querySelector(`.counter[data-for="${id}"]`);
    if (c) c.textContent = `${$(id).value.length}/${$(id).maxLength}`;
    renderPreview();
    renderSummary();
  });
}

$("f-priority").addEventListener("input", () => {
  const n = Number($("f-priority").value);
  if (Number.isInteger(n)) {
    state.draft.priority = n;
    renderRankList();
    renderSummary();
    scheduleForecast();
  }
});
$("f-cap").addEventListener("change", () => { state.draft.cap = $("f-cap").value; renderSummary(); });
$("f-quiet").addEventListener("change", () => { state.draft.quiet = $("f-quiet").checked; renderSummary(); });
$("audience-filter").addEventListener("input", renderAudienceChoices);

$("wizard-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (state.step < STEPS.length - 1) goTo(state.step + 1);
  else save(true);
});
$("wizard-back").addEventListener("click", () => goTo(Math.max(0, state.step - 1)));
$("wizard-draft").addEventListener("click", () => save(false));
$("wizard-close").addEventListener("click", closeWizard);
$("new-nudge").addEventListener("click", () => openWizard({}));

// Spot creator using orbit SDK attributes
let keyTouched = false;
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

function renderSnippet() {
  const key = $("pl-key").value || "your-spot";
  $("pl-snippet").textContent = [
    `<aside data-orbit-placement="${key}">`,
    "  <p data-orbit-headline>Default headline</p>",
    "  <p data-orbit-body>Default message</p>",
    '  <a data-orbit-cta href="/">Default action</a>',
    "</aside>",
  ].join("\n");
}
$("pl-name").addEventListener("input", () => {
  if (!keyTouched) $("pl-key").value = slug($("pl-name").value);
  renderSnippet();
});
$("pl-key").addEventListener("input", () => {
  keyTouched = true;
  renderSnippet();
});
$("pl-save").addEventListener("click", async () => {
  const body = {
    key: $("pl-key").value.trim(),
    name: $("pl-name").value.trim(),
    description: $("pl-desc").value.trim(),
    pageUrl: $("pl-url").value.trim() || null,
  };
  const msg = $("pl-message");
  if (!body.name) return void (msg.textContent = "Name the placement.");
  if (!KEY_PATTERN.test(body.key)) return void (msg.textContent = "Key uses lowercase letters, numbers, and dashes.");
  try {
    await sendJson("POST", "/api/placements", body);
    msg.textContent = "";
    for (const id of ["pl-name", "pl-key", "pl-url", "pl-desc"]) $(id).value = "";
    keyTouched = false;
    renderSnippet();
    $("new-placement").open = false;
    await refresh(true);
    state.draft.placement = body.key;
    renderWizard();
  } catch (err) {
    msg.textContent = err.message;
  }
});
renderSnippet();

// Decision simulator accepting visitor UUID OR employee/user ID (looks up visitor token cleanly)
$("try-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = $("try-person").value.trim();
  const box = $("try-result");
  if (!raw) return;
  box.classList.remove("is-error");
  try {
    let visitorId = raw;
    if (!UUID_PATTERN.test(raw)) {
      const prof = await fetchJson(`/api/profiles/${encodeURIComponent(raw)}`);
      visitorId = prof.profile?.visitorIds?.[0] ?? "";
      if (!visitorId) {
        throw new Error(`Employee "${raw}" has no browser/device visitorId yet (server-only profile).`);
      }
    }
    const q = new URLSearchParams({ visitorId, placement: $("try-placement").value || "home-nudge" });
    const decision = await fetchJson(`/api/decide?${q}`);
    if (decision.offer) {
      const top = el("div", "filter-group");
      top.append(pill("Winning nudge", "purple"), el("strong", "", decision.offer.name));
      const headline = el("div", "font-medium", `"${decision.offer.headline}"`);
      headline.style.marginTop = "6px";
      const reason = el("div", "text-sm muted", decision.reason);
      reason.style.marginTop = "4px";
      box.replaceChildren(top, headline, reason);
    } else {
      box.replaceChildren(el("div", "text-sm muted", decision.reason));
    }
  } catch (err) {
    box.classList.add("is-error");
    box.replaceChildren(el("div", "text-sm font-medium", err.message));
  }
});

const searchSpan = document.querySelector(".input-with-icon span");
if (searchSpan) searchSpan.append(icon("search", "icon-sm"));

pollForever(() => refresh(), POLL_INTERVAL_MS);
