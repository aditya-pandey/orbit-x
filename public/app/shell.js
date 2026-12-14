// The frame around every page: a sidebar with every view under its place
// (it folds to a slim rail of four places), and a bar along the top. People come with a question,
// so the places are a path (the overview, the detail, what we are doing about
// it), and each view is one way of looking, not a separate product.
//
// A page is plain HTML: <main class="page"> with a .page-header and its
// content. <body data-tool> says which view it is.

import { el, icon } from "/app/console.js";
import { queryOf, readFilters } from "/app/filters.js";
import { jumpButton } from "/app/jump.js";
import { alertsButton } from "/app/alerts.js";
// Our own dropdowns and date picker in place of the browser's (controls.js).
import "/app/controls.js";
import { setThemeChoice, themeChoice } from "/app/theme.js";

// Every view, once. mark: which tool mark stands beside its name. Overview
// uses the same list for its map of sections.
export const PLACES = [
  { id: "today", name: "Overview", path: "/app", keep: true, views: [] },
  {
    id: "journeys", name: "Analytics", path: "/app/journeys", keep: true, views: [
      { id: "journeys", name: "Scorecard", path: "/app/journeys", mark: "journeys", keep: true },
      { id: "profiles", name: "Compare groups", path: "/app/profiles", mark: "profiles", keep: true },
      { id: "pulse", name: "Usage", path: "/app/pulse", mark: "pulse", keep: true },
      { id: "traffic", name: "Traffic", path: "/app/traffic", mark: "traffic", keep: true },
      { id: "explore", name: "Explore", path: "/app/explore", mark: "explore", keep: true },
      // Shown only to people with profile access (see the session below).
      { id: "people", name: "People", path: "/app/people", mark: "people", restricted: true },
    ],
  },
  {
    id: "actions", name: "Actions", path: "/app/friction", keep: true, views: [
      { id: "friction", name: "Improvements", path: "/app/friction", mark: "friction", keep: true },
      { id: "nudges", name: "Personalization", path: "/app/nudges", mark: "nudges", keep: true },
      { id: "loops", name: "Journeys", path: "/app/loops", mark: "loops" },
      { id: "cohorts", name: "Audiences", path: "/app/groups", mark: "cohorts" },
    ],
  },
  {
    id: "data", name: "Data", path: "/app/signals", views: [
      { id: "signals", name: "Signals", path: "/app/signals", mark: "signals" },
      { id: "graph", name: "Graph", path: "/app/graph", mark: "graph" },
      { id: "trust", name: "Trust", path: "/app/trust", mark: "trust" },
      { id: "method", name: "Method", path: "/app/method", mark: "method" },
    ],
  },
  // Setup, used now and then: behind the gear in the top bar, not on the rail.
  {
    id: "settings", name: "Settings", path: "/app/connect", setup: true, views: [
      { id: "connect", name: "Connected apps", path: "/app/connect", about: "Keys and a kit for each app that sends signals" },
      { id: "destinations", name: "Destinations", path: "/app/destinations", about: "Send audiences to other systems" },
      { id: "admin", name: "Access", path: "/app/admin", about: "Workspaces, people, roles and the audit log" },
    ],
  },
];
// The rail shows a place by the mark that says it best.
const PLACE_MARK = { today: "/app/brand/orbit-symbol-reversed.svg", journeys: "/app/brand/tool-journeys-reversed.svg", actions: "/app/brand/tool-nudges-reversed.svg", data: "/app/brand/tool-signals-reversed.svg" };

function image(src, className, alt = "") {
  const img = el("img", className);
  img.src = src;
  img.alt = alt;
  return img;
}
function link(className, item, current, mark) {
  const a = el("a", className);
  a.href = item.path;
  if (mark) a.append(image(mark, "mark"));
  a.append(el("span", "", item.name));
  if (item.id === current) a.setAttribute("aria-current", "page");
  // Dates and filters follow you to every page that uses them.
  if (item.keep) a.addEventListener("click", () => { a.href = `${item.path}?${queryOf(readFilters())}`; });
  return a;
}

// A button that opens a list. Closes on Escape, a click elsewhere, or a choice.
function menu(button, fill) {
  const wrap = el("div", "menu");
  const list = el("div", "menu-list");
  list.hidden = true;
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  const open = (show) => {
    list.hidden = !show;
    button.setAttribute("aria-expanded", String(show));
  };
  button.addEventListener("click", async () => {
    if (!list.childElementCount) await fill(list);
    open(list.hidden);
  });
  document.addEventListener("click", (event) => { if (!wrap.contains(event.target)) open(false); });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !list.hidden) { open(false); button.focus(); }
  });
  wrap.append(button, list);
  return wrap;
}

const sandboxName = (name) => ({ prod: "Live", dev: "Development", demo: "Demo" })[name] ?? name;

function workspaceMenu(session) {
  const { name, slug, sandbox } = session.workspace;
  // The sandbox first, in its own colour (like Adobe's Prod badge), then
  // the workspace: the start of the path to this page.
  const button = el("button", "workspace");
  // A demo workspace says "synthetic" in the same place at every width.
  const pill = el("span", `env-pill env-${sandbox}`, sandboxName(sandbox));
  if (sandbox === "demo") {
    pill.append(el("span", "env-note", " · synthetic"));
    pill.title = "Synthetic data: generated for the demo. It describes no real employees.";
  }
  button.append(pill, el("span", "ws-name hide-small", name), icon("chevronDown", "icon-sm"));
  button.setAttribute("aria-label", `Workspace: ${name}, ${sandboxName(sandbox)}. Change`);
  return menu(button, async (list) => {
    const { spaces } = await (await fetch("/api/spaces")).json();
    const next = encodeURIComponent(location.pathname);
    let last = "";
    for (const s of spaces) {
      if (s.slug !== last) list.append(el("div", "menu-group", s.workspace));
      last = s.slug;
      const a = el("a", "", sandboxName(s.sandbox));
      a.href = `/app/switch?space=${encodeURIComponent(s.ref)}&next=${next}`;
      if (s.ref === `${slug}/${sandbox}`) a.setAttribute("aria-current", "true");
      list.append(a);
    }
  });
}

// Help: where the answers about this console live.
function helpMenu() {
  const button = el("button", "icon-button");
  button.append(icon("help"));
  button.setAttribute("aria-label", "Help");
  button.title = "Help";
  return menu(button, (list) => {
    const go = (text, href, note) => {
      const a = el("a", "", text);
      a.href = href;
      if (note) a.append(el("small", "", note));
      return a;
    };
    const search = el("button", "", "Search pages, journeys and tasks");
    search.type = "button";
    search.append(el("kbd", "", /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K"));
    search.addEventListener("click", () => document.querySelector(".jump-button")?.click());
    list.append(
      el("div", "menu-group", "Help"), search,
      go("Take the tour", "/app?tour=1", "One minute, on Overview"),
      go("How a score is made", "/app/trust#score", "Trust"),
      go("Privacy rules", "/app/trust#privacy", "Trust"),
      go("What each signal may carry", "/app/connect#events", "Contracts"),
      go("Connect an app", "/app/connect", "Kits and keys"),
      go("Design system", "/app/design", "Colours, type and parts"),
      el("hr"), el("div", "menu-group", "Keys"),
    );
    for (const [keys, what] of [["⌘K  /", "Search"], ["Esc", "Close a menu or search"], ["↑ ↓  Enter", "Move and open, in search"]]) {
      const row = el("div", "menu-keys");
      row.append(el("span", "", what), el("kbd", "", keys));
      list.append(row);
    }
  });
}

// Settings: setup pages, each with a line on what it is for.
// Light, dark, or whatever the computer is set to (the default). Like
// Adobe's Appearance setting: kept in this browser, applied to every page.
function appearancePicker() {
  const box = el("div", "segmented theme-pick");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Appearance");
  const options = [["system", "System", "monitor"], ["light", "Light", "sun"], ["dark", "Dark", "moon"]];
  const mark = () => { for (const b of box.children) b.setAttribute("aria-pressed", String(b.dataset.theme === themeChoice())); };
  for (const [id, name, glyph] of options) {
    const b = el("button");
    b.type = "button";
    b.dataset.theme = id;
    b.append(icon(glyph, "icon-sm"), el("span", "", name));
    box.append(b);
  }
  box.addEventListener("click", (event) => {
    const b = event.target.closest("button");
    if (!b) return;
    setThemeChoice(b.dataset.theme);
    mark();
  });
  mark();
  return box;
}

function settingsMenu() {
  const setup = PLACES.find((p) => p.setup);
  const button = el("button", "icon-button");
  button.append(icon("gear"));
  button.setAttribute("aria-label", "Settings");
  button.title = "Settings";
  if (setup.views.some((v) => v.id === document.body.dataset.tool)) button.classList.add("is-here");
  return menu(button, (list) => {
    list.append(el("div", "menu-group", "Appearance"), appearancePicker(), el("hr"));
    list.append(el("div", "menu-group", "Settings"));
    for (const v of setup.views) {
      const a = el("a", "menu-two", v.name);
      a.href = v.path;
      a.append(el("small", "", v.about));
      if (v.id === document.body.dataset.tool) a.setAttribute("aria-current", "page");
      list.append(a);
    }
  });
}

function accountMenu(session) {
  const button = el("button", "account");
  button.append(el("span", "me", session.user.login.slice(0, 2).toUpperCase()));
  button.setAttribute("aria-label", `Signed in as ${session.user.login}`);
  return menu(button, (list) => {
    const out = el("button", "", "Sign out");
    out.type = "button";
    out.addEventListener("click", async () => {
      await fetch("/api/logout", { method: "POST" });
      location.assign("/app/login");
    });
    list.append(el("div", "menu-group", session.user.login), out);
  });
}

// ---------- Tabs inside one page (e.g. Connected apps: Sources, Contracts) ----------

let tabRow = null;
export function setPageTabs(items, onSelect) {
  tabRow ??= document.querySelector(".page-header").insertAdjacentElement("afterend", el("div", "page-tabs segmented"));
  tabRow.replaceChildren(...items.map((item) => {
    const b = el("button", "", item.label);
    b.type = "button";
    b.dataset.tab = item.id;
    b.setAttribute("aria-pressed", String(Boolean(item.active)));
    b.addEventListener("click", () => onSelect(item.id));
    return b;
  }));
}
export function setActiveTab(id) {
  for (const b of tabRow?.children ?? []) b.setAttribute("aria-pressed", String(b.dataset.tab === id));
}

// ---------- Drawing the frame ----------
//
// One navigation along the top (owner's call, 12 Dec 2026: "left navigation
// should be fit at top"): the four places sit in the top bar, the views of
// the place you are in are tabs under it (like the tabs across an Adobe
// Analytics project), and the page gets the full width. Setup pages sit
// behind the gear, apart from the pages people use every day, the way Adobe
// keeps its Admin Console apart from the products. On a phone the places
// move to a bar at the bottom, in reach of a thumb (the .rail element).

const current = document.body.dataset.tool ?? "today";
// Pages reached from the Help menu, outside the four places.
const ASIDE = [{ id: "design", name: "Design system", path: "/app/design" }];
const aside = ASIDE.find((a) => a.id === current);
const place = PLACES.find((p) => p.id === current || p.views.some((v) => v.id === current))
  ?? (aside ? { id: "help", name: "Help", path: aside.path, views: [aside] } : PLACES[0]);
const main = document.querySelector("main.page");
// An open sidebar was remembered here before 12 Dec 2026; there is none now.
try { localStorage.removeItem("orbit-nav"); } catch {}
// The first content of a page rises into place (orbit.css, Motion); after
// that, new content only fades in. filters.js ends this sooner once drawn.
document.documentElement.dataset.enter = "";
setTimeout(() => { delete document.documentElement.dataset.enter; }, 2500);
const calm = matchMedia("(prefers-reduced-motion: reduce)");

const rail = el("nav", "rail");
rail.setAttribute("aria-label", "Main");
for (const p of PLACES.filter((p) => !p.setup)) rail.append(link("rail-link", p, place.id, PLACE_MARK[p.id]));

// The four places in the top bar, each with its mark.
const TOP_MARK = { today: "/app/brand/orbit-symbol.svg", journeys: "/app/brand/tool-journeys.svg", actions: "/app/brand/tool-nudges.svg", data: "/app/brand/tool-signals.svg" };
const places = el("nav", "places");
places.setAttribute("aria-label", "Main");
for (const p of PLACES.filter((p) => !p.setup)) places.append(link("place-link", p, place.id, TOP_MARK[p.id]));

const bar = el("header", "topbar");
const home = el("a", "topbar-logo");
home.href = "/app";
home.append(image("/app/brand/orbit-experience-lockup-light.svg", "", "orbit experience, go to Overview"));
// On a narrow phone only the symbol fits beside the workspace and the tools.
home.append(image("/app/brand/orbit-symbol.svg", "topbar-symbol", "orbit experience, go to Overview"));

// The views of this place, as tabs over the page.
const views = el("nav", "view-tabs");
views.setAttribute("aria-label", `${place.name}: ways to look`);
const viewLink = (v) => link("view-link", v, current, v.mark ? `/app/brand/tool-${v.mark}.svg` : null);
views.append(...place.views.filter((v) => !v.restricted).map(viewLink));

const here = place.views.find((v) => v.id === current);
const right = el("div", "topbar-right");
// The workspace switcher sits with the tools on the right, where Adobe keeps
// the organisation and sandbox (filled in once the session is known).
const wsSlot = el("div", "ws-slot");
// Every page this person may open, with the dates and filters kept.
let seesProfiles = false;
const pagesNow = () => PLACES.flatMap((p) => (p.views.length ? p.views : [p]).map((v) => ({
  name: v.name, group: "Pages", note: v === p ? "" : p.name, restricted: v.restricted,
  href: v.keep ? `${v.path}?${queryOf(readFilters())}` : v.path,
}))).filter((item) => !item.restricted || seesProfiles)
  .concat(ASIDE.map((a) => ({ name: a.name, group: "Pages", note: "Help", href: a.path })));
// Pages opened lately on this browser, for the search to offer first.
const RECENT_KEY = "orbit-recent";
let recent = [];
try { recent = JSON.parse(localStorage.getItem(RECENT_KEY)) ?? []; } catch {}
const recentNow = () => recent.filter((r) => r.path !== location.pathname).slice(0, 5).map((r) => ({ name: r.name, note: r.place, group: "Recent", href: r.href }));
try {
  const me = { path: location.pathname, href: location.pathname + location.search, name: here?.name ?? place.name, place: here ? place.name : "" };
  localStorage.setItem(RECENT_KEY, JSON.stringify([me, ...recent.filter((r) => r.path !== me.path)].slice(0, 8)));
} catch {}
right.append(wsSlot, jumpButton(pagesNow, recentNow), helpMenu(), settingsMenu());
bar.append(home, places, right);

// A header button that takes you to a form further down the page, such as
// "Connect an app": the list people come to check stays on top.
for (const button of main.querySelectorAll("[data-jump-to]")) {
  button.addEventListener("click", () => {
    const form = document.getElementById(button.dataset.jumpTo)?.closest("section");
    if (!form) return;
    form.scrollIntoView({ behavior: calm.matches ? "auto" : "smooth", block: "start" });
    form.querySelector("input:not([type=hidden]), select, textarea")?.focus({ preventScroll: true });
    form.classList.remove("is-called");
    void form.offsetWidth;
    form.classList.add("is-called");
  });
}

// One header shape on every page: the title and its buttons on one line, any
// tabs under it, then the filters on a line of their own.
const header = main.querySelector(".page-header");
const filterRow = header?.querySelector(".filters");
if (filterRow) header.after(filterRow);

const column = el("div", "column");
main.replaceWith(column);
column.append(bar, main);
if (views.childElementCount && !aside) main.prepend(views);
document.body.prepend(rail);
// On a phone the current view can sit past the edge of the row: bring it to
// the middle. Only the row scrolls, never the page.
// When the tabs don't fit (phones), scroll just far enough to show the
// current one, and start the row on a whole tab, never half of one.
const showCurrentView = () => {
  const now = views.querySelector("[aria-current]");
  if (!now || views.scrollWidth <= views.clientWidth) return;
  const row = views.getBoundingClientRect();
  const at = (tab) => tab.getBoundingClientRect().left - row.left + views.scrollLeft;
  const tabs = [...views.children];
  const need = at(now) + now.offsetWidth - views.clientWidth;
  views.scrollLeft = need <= 0 ? 0 : Math.min(at(now), at(tabs.find((t) => at(t) >= need) ?? now));
};
showCurrentView();

const favicon = el("link");
favicon.rel = "icon";
favicon.type = "image/svg+xml";
const mine = place.views.find((v) => v.id === current)?.mark;
favicon.href = mine ? `/app/brand/tool-${mine}-tile.svg` : "/app/brand/orbit-favicon.svg";
document.head.append(favicon);

fetch("/api/session").then((r) => r.json()).then((session) => {
  if (session.user?.mustChangePassword && current !== "admin") return location.assign("/app/admin#account");
  if (session.profileAccess) {
    seesProfiles = true;
    views.append(...place.views.filter((v) => v.restricted).map(viewLink));
    showCurrentView();
  }
  if (session.workspace) {
    document.title = document.title.replace(" · orbit experience", ` · ${session.workspace.name} · orbit experience`);
    wsSlot.append(workspaceMenu(session));
    right.querySelector(".jump-button").after(alertsButton(`${session.workspace.slug}/${session.workspace.sandbox}`));
  }
  if (session.user && session.authRequired) right.append(accountMenu(session));
}).catch(() => {});
