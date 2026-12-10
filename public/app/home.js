// orbit experience Overview: top-level KPIs, onboarding progress, recent cohorts/nudges/loops, and 7 product cards.

import { GROUPS, PRODUCTS, productMark, setSidebarMenu } from "/app/shell.js";
import { el, icon, formatNumber, fetchJson, renderStats, pollForever } from "/app/console.js";

setSidebarMenu([
  { label: "Workspace", items: [{ id: "overview", label: "Overview", icon: "home", href: "/app", active: true }] },
  ...GROUPS.map((group) => ({
    label: group,
    items: PRODUCTS.filter((p) => p.group === group).map((p) => ({ id: p.slug, label: p.name, icon: p.icon, href: p.path })),
  })),
]);

const POLL_INTERVAL_MS = 5000;

function keyNumbers(summary, report, segments, offers, journeys, expScore) {
  return {
    signals:  [summary.eventsLast24h, "signals, last 24 hours"],
    graph:    [summary.members, "identified people, all time"],
    profiles: [summary.profiles, "unified profiles"],
    pulse:    [expScore?.sampleSize ? `${expScore.score}/100` : report.totals.people, expScore?.sampleSize ? "Experience Score (30d)" : "people, last 30 days"],
    cohorts:  [segments.segments.length, "active cohorts"],
    nudges:   [offers.offers.length, "configured nudges"],
    loops:    [journeys.journeys.filter((j) => j.status === "live").length, "live loops"],
  };
}

function makeModuleCard(product, [value, label]) {
  const link = el("a", "module-card");
  link.href = product.path;
  link.style.setProperty("--card-colour", product.colour);

  const top = el("div", "module-card-top");
  const iconWrap = el("div", "module-icon-wrap");
  const mark = el("img", "product-mark-lg");
  mark.src = productMark(product.slug);
  mark.alt = "";
  iconWrap.append(mark);
  top.append(iconWrap, icon("arrowRight", "icon-sm muted"));

  const text = el("div");
  text.append(el("h3", "", product.name), el("p", "", product.line));

  const metric = el("div", "module-card-metric");
  metric.append(el("strong", "", typeof value === "number" ? formatNumber(value) : String(value)), el("span", "", label));

  link.append(top, text, metric);
  return link;
}

function renderGettingStarted(setup) {
  const steps = [
    ["Connect an app or server", "Register orbit Web, Mobile, Kiosk, or another app with its own write key.", setup.sources > 0, "/app/connect#sources"],
    ["Allow browser origins", "List app origins so browsers allow consented signal collection.", setup.websites.length > 0, "/app/connect#sources"],
    ["Receive the first signal", "Send a screen view, task completion, or server event.", setup.sourcesSending > 0 || setup.events > 0, "/app/connect#sources"],
    ["Check signal quality", "Inspect schemas and verify nothing is quarantined in Signals.", setup.events > 0 && setup.rejected24h === 0, "/app/signals"],
    ["Create a cohort", "Group people by role, plant, shift, or workflow behavior.", setup.audiences > 0, "/app/cohorts"],
    ["Publish a nudge", "Pick a placement, a cohort, shift rules, and the copy.", setup.liveOffers > 0, "/app/nudges"],
    ["Launch a loop", "Automate D1–D90 onboarding or workflow follow-ups.", setup.liveJourneys > 0, "/app/loops"],
  ];
  const done = steps.filter((s) => s[2]).length;
  const card = document.getElementById("getting-started");
  card.hidden = false;
  const head = el("div", "card-head");
  const title = el("div", "card-head-title");
  const h = el("h2", "", done === steps.length ? "Workspace ready" : "Get started");
  h.id = "gs-h";
  title.append(h, el("p", "", done === steps.length ? `All ${steps.length} setup checks complete in ${setup.workspace} · ${setup.sandbox}.` : `${done} of ${steps.length} completed in ${setup.workspace} · ${setup.sandbox}.`));
  const bar = el("div", "gs-bar");
  const fill = el("div", "gs-fill");
  fill.style.width = `${Math.round((done / steps.length) * 100)}%`;
  bar.append(fill);
  head.append(title, bar);
  card.replaceChildren(head);
  if (done === steps.length) return;
  const list = el("ol", "gs-steps");
  for (const [name, hint, ok, href] of steps) {
    const li = el("li", ok ? "is-done" : "");
    const link = el("a", "", "");
    link.href = href;
    link.append(el("span", "gs-tick", ok ? "✓" : ""), el("strong", "", name), el("span", "text-sm muted", hint));
    li.append(link);
    list.append(li);
  }
  card.append(list);
}

function renderRecent(segments, offers, journeys) {
  const column = (title, href, items) => {
    const box = el("section", "card recent");
    const head = el("div", "card-head");
    const t = el("div", "card-head-title");
    t.append(el("h2", "", title));
    const all = el("a", "btn ghost sm", "View all");
    all.href = href;
    head.append(t, all);
    const list = el("ul", "recent-list");
    for (const item of items.slice(0, 4)) {
      const li = el("li");
      const a = el("a", "", item.name);
      a.href = item.link;
      li.append(a, el("span", "text-xs muted", item.meta));
      list.append(li);
    }
    if (!items.length) list.append(el("li", "muted text-sm", "None yet"));
    box.append(head, list);
    return box;
  };
  const newest = (rows) => [...rows].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  document.getElementById("recent").replaceChildren(
    column("Recent cohorts", "/app/cohorts", newest(segments).map((s) => ({ name: s.name, link: "/app/cohorts", meta: `${formatNumber(s.size)} people` }))),
    column("Recent nudges", "/app/nudges", newest(offers).map((o) => ({ name: o.name, link: "/app/nudges", meta: `${o.placement} · ${o.active ? "live" : "paused"}` }))),
    column("Recent loops", "/app/loops", newest(journeys).map((j) => ({ name: j.name, link: `/app/loops?id=${encodeURIComponent(j.id)}`, meta: j.status }))),
  );
}

async function refresh() {
  const [summary, report, segments, offers, journeys, setup, expScore] = await Promise.all([
    fetchJson("/api/summary"),
    fetchJson("/api/reports/trend"),
    fetchJson("/api/segments"),
    fetchJson("/api/offers"),
    fetchJson("/api/journeys"),
    fetchJson("/api/setup"),
    fetchJson("/api/reports/experience-score").catch(() => null),
  ]);
  document.getElementById("home-title").textContent = `${setup.workspace} · ${setup.sandbox === "prod" ? "Prod" : setup.sandbox}`;
  renderGettingStarted(setup);
  renderRecent(segments.segments, offers.offers, journeys.journeys);
  renderStats(document.getElementById("stats"), summary);
  const numbers = keyNumbers(summary, report, segments, offers, journeys, expScore);
  document.getElementById("product-grid").replaceChildren(...GROUPS.map((group) => {
    const section = el("section", "module-group");
    const grid = el("div", "module-grid");
    grid.append(...PRODUCTS.filter((p) => p.group === group).map((p) => makeModuleCard(p, numbers[p.slug])));
    section.append(el("h2", "module-group-title", group), grid);
    return section;
  }));
}

pollForever(refresh, POLL_INTERVAL_MS);
