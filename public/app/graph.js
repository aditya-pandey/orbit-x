// Graph product console: cross-device and cross-app identity map + stitching rules.

import { GROUPS, PRODUCTS, setActiveMenu, setMenuBadge, setSidebarMenu } from "/app/shell.js";
import {
  copyButton,
  el,
  fetchJson,
  formatNumber,
  formatRelative,
  icon,
  pill,
  pollForever,
  renderKpis,
  shortId,
} from "/app/console.js";

const VIEWS = ["graph", "rules"];
let currentView = "graph";
let kindFilter = "all";
let traffic = "real";
let searchQuery = "";
let people = [];
let sourcesById = new Map();

function showView(view) {
  currentView = VIEWS.includes(view) ? view : "graph";
  setActiveMenu(currentView);
  for (const v of VIEWS) {
    const node = document.getElementById(`view-${v}`);
    if (node) node.hidden = v !== currentView;
  }
  history.replaceState(null, "", currentView === "graph" ? "/app/graph" : `/app/graph#${currentView}`);
}

setSidebarMenu(
  [
    {
      label: "Graph",
      items: [
        { id: "graph", label: "People & links", icon: "fingerprint", badge: 0, active: true },
        { id: "rules", label: "Stitching rules", icon: "branch" },
      ],
    },
    {
      label: "Workspace",
      items: [
        { id: "overview", label: "Overview", icon: "home", href: "/app" },
        { id: "connect", label: "Connect apps", icon: "plus", href: "/app/connect" },
      ],
    },
    ...GROUPS.map((g) => ({
      label: g,
      items: PRODUCTS.filter((p) => p.group === g && p.slug !== "graph").map((p) => ({
        id: p.slug,
        label: p.name,
        icon: p.icon,
        href: p.path,
      })),
    })),
  ],
  (id) => showView(id),
);

function sourceName(id) {
  return sourcesById.get(id)?.name ?? id;
}

function initials(person) {
  if (!person.memberNumber) return "?";
  const s = String(person.memberNumber);
  return s.slice(0, 2).toUpperCase();
}

function renderTable() {
  const tbody = document.getElementById("graph-body");
  const meta = document.getElementById("graph-meta");
  const q = searchQuery.trim().toLowerCase();

  const filtered = people.filter((p) => {
    const apps = p.sourcesUsed ?? [];
    const devices = p.visitorIds ?? [];
    if (kindFilter === "identified" && !p.memberNumber) return false;
    if (kindFilter === "multi" && apps.length <= 1 && devices.length <= 1) return false;
    if (!q) return true;
    const hay = [p.id, p.memberNumber ?? "", ...apps.map(sourceName), ...devices].join(" ").toLowerCase();
    return hay.includes(q);
  });

  if (meta) {
    meta.textContent = `Showing ${filtered.length} of ${people.length} resolved identities (${traffic} traffic).`;
  }

  if (!filtered.length) {
    const tr = el("tr");
    const td = el("td", "empty", "No matching identities yet.");
    td.colSpan = 5;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  tbody.replaceChildren(
    ...filtered.map((p) => {
      const tr = el("tr");
      const apps = p.sourcesUsed ?? [];
      const devices = p.visitorIds ?? [];

      const idTd = el("td");
      const wrap = el("div", "detail-identity");
      const av = el("div", p.memberNumber ? "avatar" : "avatar unknown", initials(p));
      const info = el("div");
      const link = el("a", "table-link");
      link.href = `/app/profiles?id=${encodeURIComponent(p.memberNumber ?? devices[0] ?? p.id)}`;
      link.append(
        el("span", p.memberNumber ? "mono" : "", p.memberNumber ?? `Visitor ${shortId(p.id)}`),
        icon("arrowRight", "icon-sm"),
      );
      const sub = el("div", "detail-meta");
      sub.append(pill(p.memberNumber ? "Identified" : "Anonymous", p.memberNumber ? "green" : "grey"));
      info.append(link, sub);
      wrap.append(av, info);
      idTd.append(wrap);

      const appsTd = el("td");
      if (apps.length) {
        const list = el("div", "detail-badges");
        for (const src of apps) list.append(pill(sourceName(src), "blue"));
        appsTd.append(list);
      } else {
        appsTd.append(el("span", "muted", "Legacy / unset"));
      }

      const devTd = el("td");
      if (devices.length) {
        const list = el("div", "detail-badges");
        for (const v of devices.slice(0, 3)) list.append(copyButton(v, shortId(v)));
        if (devices.length > 3) list.append(pill(`+${devices.length - 3} more`, "grey"));
        devTd.append(list);
      } else {
        devTd.append(el("span", "muted", "Server-only"));
      }

      const evTd = el("td", "num", formatNumber(p.events));
      const seenTd = el("td", "nowrap", formatRelative(p.lastSeen));

      tr.append(idTd, appsTd, devTd, evTd, seenTd);
      return tr;
    }),
  );
}

async function refresh() {
  const [summary, peopleRes, sourcesRes] = await Promise.all([
    fetchJson("/api/summary"),
    fetchJson(`/api/people?limit=100&traffic=${encodeURIComponent(traffic)}`),
    fetchJson("/api/sources"),
  ]);
  sourcesById = new Map((sourcesRes.sources ?? []).map((s) => [s.id, s]));
  people = peopleRes.people ?? [];

  const multiAppCount = people.filter((p) => (p.sourcesUsed ?? []).length > 1).length;
  renderKpis(document.getElementById("stats"), [
    { label: "Identified people", value: summary.members, hint: "Stitched to an employee/user ID", iconName: "fingerprint" },
    { label: "Multi-app people", value: multiAppCount, hint: "Active across 2+ connected apps", iconName: "layers" },
    { label: "Multi-device", value: summary.multiBrowser, hint: `${formatNumber(summary.browsers)} total visitor tokens`, iconName: "users" },
    { label: "Anonymous", value: summary.anonymous, hint: "Waiting for sign-in bridge", iconName: "eye" },
  ]);
  setMenuBadge("graph", people.length);
  renderTable();
}

const searchBox = document.querySelector(".input-with-icon span");
if (searchBox) searchBox.append(icon("search", "icon-sm"));

document.getElementById("kind-filter")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-kind]");
  if (!btn) return;
  kindFilter = btn.dataset.kind;
  for (const b of document.querySelectorAll("#kind-filter button")) {
    b.setAttribute("aria-pressed", String(b.dataset.kind === kindFilter));
  }
  renderTable();
});

document.getElementById("traffic-filter")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-traffic]");
  if (!btn) return;
  traffic = btn.dataset.traffic;
  for (const b of document.querySelectorAll("#traffic-filter button")) {
    b.setAttribute("aria-pressed", String(b.dataset.traffic === traffic));
  }
  poller.trigger();
});

document.getElementById("graph-search")?.addEventListener("input", (e) => {
  searchQuery = e.target.value;
  renderTable();
});

const poller = pollForever(refresh, 5000);
showView(location.hash.replace(/^#/, ""));
window.addEventListener("hashchange", () => showView(location.hash.replace(/^#/, "")));
