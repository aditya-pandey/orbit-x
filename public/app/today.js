// Overview: Flow, one line over time, every task as a light card, and
// a map of every other section, each with one live finding in words. The
// numbers behind all of it are one click away, in the section that owns them.

import { el, fetchJson, formatNumber, icon } from "/app/console.js";
import { dial, flowStrip, frictionWords, hint, pct, term, whole } from "/app/ex.js";
import { ask, askDays, beforeName, blank, drawFilters, labelFor, linkTo, tooSmall, useLabels, whoName, withFilters } from "/app/filters.js";
import { card, hourName } from "/app/charts.js";
import { measuresCard, scoreChange } from "/app/measures.js";
import { taskCards } from "/app/tasks.js";
import { PLACES } from "/app/shell.js";
import { seenTour, startTour } from "/app/tour.js";

const $ = (id) => document.getElementById(id);
const wide = (node, size) => { node.classList.add(size); return node; };

function scoreCard(report, filters) {
  const { index } = report;
  const facts = el("div", "dial-facts");
  // A fact is named by a term when the word itself needs explaining.
  const add = (name, value, about, tone = "") => { const d = el("div"); const label = el("span"); label.append(about === null ? term(name, name.toLowerCase()) : name); d.append(label, el("strong", tone, value)); if (about) hint(d, () => [name, ...about]); facts.append(d); };
  const moved = scoreChange(index.change);
  add("Change", moved.text, [`Against the ${beforeName(filters)}`, ...(index.ci ? [`Likely range now: ${whole(index.ci[0])}–${whole(index.ci[1])}%`] : [])], moved.tone);
  add("Delivery", pct(index.kpis.delivery.value), null);
  add("Ease", pct(index.kpis.ease.value), null);
  const box = card([term("Flow", "flow"), " by journey"], report.method.status === "provisional" ? "Provisional promises" : null, dial(report, filters), facts);
  const below = index.belowFloor.map((id) => report.journeys.find((j) => j.id === id)?.name).filter(Boolean);
  if (below.length) box.append(el("p", "quiet-note", `Below the ${report.method.floor}% floor for a critical journey: ${below.join(", ")}.`));
  return box;
}

// Where the moments that didn't flow were lost, letter by letter.
function lossCard(report, filters) {
  const { index } = report;
  const note = el("p", "flow-key", `Of ${formatNumber(index.n)} moments, ${formatNumber(index.flowed)} flowed. Each of the others is counted once, at the first letter it missed, so the losses add up.`);
  const key = el("span", "block-note");
  key.append(term("Read FLOW left to right", "FLOW"));
  return card([term("Where moments were lost", "moment")], key, flowStrip(index, { href: linkTo("/app/friction", filters) }), note);
}

// ---------- The map of sections ----------

const ABOUT_PLACE = { journeys: "Understand why", actions: "Act on it", data: "Check the data" };
const ICON = { explore: "chart", people: "users", connect: "zap", destinations: "send", admin: "shield" };
const DAY_NAMES = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
const DEVICE = { web: "on the web", mobile: "on phones", kiosk: "at kiosks" };
const plural = (n, one, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

// One live sentence per section. Each starts as a plain description and is
// replaced when its numbers arrive; a section that can't answer keeps it.
function findings(report, filters, session) {
  const weakest = report.journeys.filter((j) => j.score !== null).sort((a, b) => a.score - b.score)[0];
  const first = report.friction[0];
  return {
    journeys: { plain: "Every journey and its Flow", now: weakest && `${weakest.name} is the weakest journey` },
    profiles: {
      plain: "Flow for each worker type, location and shift",
      later: ask("profiles", filters).then((r) => {
        const low = r.groups?.filter((g) => g.index !== null && g.index !== undefined).sort((a, b) => a.index - b.index)[0];
        if (!low) return null;
        const name = labelFor(low.by, low.value);
        const who = { channel: `people using the ${name.toLowerCase()} app`, location: `people at ${name}`, language: `people using it in ${name}` }[low.by] ?? name;
        return `Hardest for ${who}`;
      }),
    },
    pulse: {
      plain: "How much, when and on which device",
      later: ask("pulse", filters).then((r) => {
        let best = { n: -1 };
        r.week?.forEach((hours, d) => hours.forEach((n, h) => { if (n !== null && n > best.n) best = { n, d, h }; }));
        const sums = {};
        for (const day of r.daily ?? []) for (const k of Object.keys(DEVICE)) sums[k] = (sums[k] ?? 0) + (day[k] ?? 0);
        const top = Object.entries(sums).sort((a, b) => b[1] - a[1])[0];
        return best.n > 0 && `Busiest on ${DAY_NAMES[best.d]} at ${hourName(best.h)}${top ? `, mostly ${DEVICE[top[0]]}` : ""}`;
      }),
    },
    explore: { plain: "Build your own table, or start from a ready-made one" },
    people: { plain: "One employee's profile, by employee ID. Every look is logged" },
    friction: {
      plain: "What would raise Flow most, and whether changes worked",
      now: first && `Start with ${frictionWords(first).title.toLowerCase()} in ${first.transaction}`,
      later: fetchJson("/api/ex/fixes").then(({ fixes }) => {
        if (!fixes?.length || !first) return null;
        const better = fixes.filter((f) => f.result === "better").length;
        return `Start with ${frictionWords(first).title.toLowerCase()} in ${first.transaction}. ${better} of ${plural(fixes.length, "change")} improved`;
      }),
    },
    nudges: {
      plain: "Show the right card to the right people in the app",
      later: fetchJson("/api/offers").then(({ offers }) => {
        const live = (offers ?? []).filter((o) => o.active);
        return live.length ? `${plural(live.length, "nudge")} running` : "Nothing running yet";
      }),
    },
    loops: {
      plain: "Steps that run over days, such as a new joiner's first week",
      later: fetchJson("/api/journeys").then(({ journeys }) => {
        const live = (journeys ?? []).filter((j) => j.status === "live");
        const inside = live.reduce((n, j) => n + (j.active ?? 0), 0);
        return live.length ? `${plural(live.length, "journey")} live, ${plural(inside, "person", "people")} in one now` : "None live yet";
      }),
    },
    cohorts: {
      plain: "Saved groups of people for personalization and journeys",
      later: fetchJson("/api/segments").then(({ segments }) => segments?.length && `${plural(segments.length, "audience")}. Largest: ${[...segments].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0].name}`),
    },
    signals: {
      plain: "What each app sends, as it arrives",
      later: askDays("signals", filters).then((r) => {
        const sending = (r.apps ?? []).filter((a) => a.total > 0).length;
        return sending && `Arriving from ${plural(sending, "app")}${r.refused ? `, ${plural(r.refused, "refused")}` : ", none refused"}`;
      }),
    },
    graph: { plain: "The same people across apps" },
    trust: { plain: `Nothing is shown for fewer than ${report.method.kMin} people` },
    method: {
      plain: `Version ${report.method.version}: the journeys, their tasks and what each promises`,
      later: fetchJson("/api/ex/unmapped?days=28").then(({ tasks }) => tasks?.length && `${plural(tasks.length, "task")} arriving that no journey lists`),
    },
    connect: { plain: "Keys and set-up for each app that sends signals" },
    destinations: { plain: "Send audiences to other systems" },
    admin: { plain: "People, roles, the audit log and your account" },
  };
}

function sectionMap(report, filters, session) {
  const say = findings(report, filters, session);
  const columns = PLACES.filter((p) => p.views.length && !p.setup).map((place) => {
    const col = el("section", "map-place");
    const head = el("div", "map-head");
    head.append(el("h3", "", place.name), el("span", "", ABOUT_PLACE[place.id] ?? ""));
    const list = el("ul", "map-list");
    for (const v of place.views) {
      if (v.restricted && !session?.profileAccess) continue;
      const found = say[v.id] ?? { plain: "" };
      const a = el("a", "map-link");
      a.href = v.keep ? linkTo(v.path, filters) : v.path;
      const mark = v.mark ? el("img", "map-mark") : icon(ICON[v.id] ?? "chart", "map-mark");
      if (v.mark) { mark.src = `/app/brand/tool-${v.mark}.svg`; mark.alt = ""; }
      const text = el("span", "map-text");
      const line = el("span", "map-line", found.now || found.plain);
      text.append(el("strong", "", v.name), line);
      const arrow = el("span", "map-go", "→");
      arrow.setAttribute("aria-hidden", "true");
      a.append(mark, text, arrow);
      found.later?.then((words) => { if (words) line.textContent = words; }).catch(() => {});
      const li = el("li");
      li.append(a);
      list.append(li);
    }
    col.append(head, list);
    return col;
  });
  const grid = el("div", "map");
  grid.append(...columns);
  return card("Sections", null, grid);
}

// ---------- The page ----------

const session = fetchJson("/api/session").catch(() => null);
// The walkthrough: on a first visit, or when Help asks for it (?tour=1).
// Only once per page load, and only when there is a Flow to point at.
const asked = new URLSearchParams(location.search);
let tour = asked.has("tour") || !seenTour();
if (asked.has("tour")) { asked.delete("tour"); history.replaceState(null, "", `${location.pathname}${asked.size ? `?${asked}` : ""}`); }

withFilters(async (filters, go, current) => {
  const report = await ask("index", filters);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, report.choices, go);
  $("title").textContent = whoName(filters) ? `Overview: ${whoName(filters)}` : "Overview";
  const content = $("content");
  if (report.hidden) return tooSmall(content, report, filters);
  if (report.index.score === null) {
    return blank(content, "No Flow yet", report.runs ? `${formatNumber(report.runs)} tasks recorded. Flow needs ${report.method.nMin} moments from ${report.method.kMin} or more people.` : "Connect an app to start measuring. The Demo workspace shows this page with data.", { label: "Connect an app", href: "/app/connect" });
  }
  const tasks = report.journeys.flatMap((j) => j.transactions.filter((t) => t.score !== null).map((t) => ({ ...t, journeyId: j.id, journey: j.name })));
  content.className = "board";
  const cards = taskCards(tasks, report, filters);
  content.replaceChildren(
    wide(scoreCard(report, filters), "w4"),
    wide(measuresCard({ metrics: report.metrics, trend: report.trend, score: report.index.score, change: report.index.change, kpis: report.index.kpis }, filters, { compact: true }), "w8"),
    lossCard(report, filters),
    card("Tasks", cards.sort, cards.grid),
    sectionMap(report, filters, await session),
  );
  if (tour) { tour = false; setTimeout(startTour, 700); }
});
