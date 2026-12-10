// Profiles product console: master-detail directory of unified profiles with traits, connected apps, cohorts, timeline, and privacy erase.

import { GROUPS, PRODUCTS, setMenuBadge, setSidebarMenu } from "/app/shell.js";
import {
  copyButton,
  describeEvent,
  el,
  fetchJson,
  formatDateTime,
  formatNumber,
  formatRelative,
  icon,
  pill,
  shortId,
  typeInfo,
} from "/app/console.js";

const TRAIT_LABELS = {
  locationId: "Location / Plant",
  plant: "Plant",
  persona: "Persona",
  shiftCode: "Shift",
  grade: "Grade",
  language: "Language",
  joinedOn: "Joined on",
  department: "Department",
  role: "Role",
  plan: "Plan",
  region: "Region",
};

let profiles = [];
let sourcesById = new Map();
let identityFilter = "all";
let appFilter = "all";
let searchQuery = "";
let selectedId = new URLSearchParams(location.search).get("id");
let activeTab = "overview";
let currentDetail = null;
let currentEvents = [];
let confirmForget = false;

setSidebarMenu([
  {
    label: "Profiles",
    items: [
      { id: "directory", label: "People directory", icon: "users", active: true, badge: 0 },
      { id: "import", label: "Import CSV traits", icon: "upload", href: "/app/connect#import" },
    ],
  },
  {
    label: "Workspace",
    items: [
      { id: "overview", label: "Overview", icon: "home", href: "/app" },
      { id: "graph", label: "Identity Graph", icon: "fingerprint", href: "/app/graph" },
    ],
  },
  ...GROUPS.map((g) => ({
    label: g,
    items: PRODUCTS.filter((p) => p.group === g && p.slug !== "profiles").map((p) => ({
      id: p.slug,
      label: p.name,
      icon: p.icon,
      href: p.path,
    })),
  })),
]);

function sourceName(id) {
  return sourcesById.get(id)?.name ?? id;
}

function initials(p) {
  if (p.memberNumber) return String(p.memberNumber).slice(0, 2).toUpperCase();
  return "?";
}

function renderAppFilter(sources) {
  const select = document.getElementById("app-filter");
  if (!select) return;
  const opts = [el("option", "", "All apps")];
  opts[0].value = "all";
  for (const s of sources) {
    const o = el("option", "", s.name);
    o.value = s.id;
    opts.push(o);
  }
  select.replaceChildren(...opts);
  select.value = appFilter;
}

function renderList() {
  const list = document.getElementById("profile-list");
  const count = document.getElementById("dir-count");
  const q = searchQuery.trim().toLowerCase();

  const filtered = profiles.filter((p) => {
    if (identityFilter === "identified" && !p.memberNumber) return false;
    if (identityFilter === "anonymous" && p.memberNumber) return false;
    const apps = p.sourcesUsed ?? [];
    if (appFilter !== "all" && !apps.includes(appFilter)) return false;
    if (!q) return true;
    const hay = [
      p.id,
      p.memberNumber ?? "",
      ...(p.visitorIds ?? []),
      ...apps.map(sourceName),
      JSON.stringify(p.attributes ?? {}),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });

  if (count) count.textContent = `${filtered.length} of ${profiles.length} profiles`;

  if (!filtered.length) {
    list.replaceChildren(el("li", "empty", "No profiles match your search."));
    return;
  }

  list.replaceChildren(
    ...filtered.map((p) => {
      const li = el("li");
      const btn = el("button", "directory-item");
      btn.type = "button";
      const lookupKey = p.memberNumber ?? p.visitorIds?.[0] ?? p.id;
      const isCurrent = selectedId && (selectedId === p.id || selectedId === p.memberNumber || p.visitorIds?.includes(selectedId));
      if (isCurrent) btn.setAttribute("aria-current", "true");

      const av = el("div", p.memberNumber ? "avatar" : "avatar unknown", initials(p));
      const main = el("div", "dir-main");
      const top = el("div", "dir-title");
      top.append(
        el("span", p.memberNumber ? "mono" : "", p.memberNumber ?? `Visitor ${shortId(p.id)}`),
        el("span", "text-sm muted", formatRelative(p.lastSeen)),
      );
      const attrs = p.attributes ?? {};
      const hintParts = [
        attrs.persona,
        attrs.locationId ?? attrs.plant,
        `${formatNumber(p.eventCount ?? 0)} signals`,
        (p.sourcesUsed ?? []).length ? `${p.sourcesUsed.length} app${p.sourcesUsed.length === 1 ? "" : "s"}` : null,
      ].filter(Boolean);
      const sub = el("div", "dir-sub", hintParts.join(" · "));

      main.append(top, sub);
      btn.append(av, main);
      btn.addEventListener("click", () => selectProfile(lookupKey));
      li.append(btn);
      return li;
    }),
  );
}

function renderPlaceholder(msg = "Select a person from the directory to view traits, connected apps, cohorts, and signal timeline.") {
  const detail = document.getElementById("profile-detail");
  const box = el("div", "placeholder");
  const ic = el("div", "placeholder-icon");
  ic.append(icon("users"));
  box.append(ic, el("strong", "", "No profile selected"), el("p", "", msg));
  detail.replaceChildren(box);
}

function renderDetail() {
  const container = document.getElementById("profile-detail");
  if (!currentDetail?.profile) {
    renderPlaceholder();
    return;
  }

  const p = currentDetail.profile;
  const segments = currentDetail.segments ?? [];
  const activeSegments = segments.filter((s) => !s.exitedAt);
  const apps = p.sourcesUsed ?? [];
  const devices = p.visitorIds ?? [];
  const attrs = p.attributes ?? {};

  const head = el("div", "detail-header");
  const ident = el("div", "detail-identity");
  ident.append(el("div", p.memberNumber ? "avatar large" : "avatar unknown large", initials(p)));
  const titleWrap = el("div");
  titleWrap.append(el("h2", "", p.memberNumber ? `ID ${p.memberNumber}` : `Visitor ${shortId(p.id)}`));
  const badges = el("div", "detail-badges");
  badges.append(pill(p.memberNumber ? "Identified" : "Anonymous", p.memberNumber ? "green" : "grey"));
  if (currentDetail.matchedBy) badges.append(pill(`Matched by ${currentDetail.matchedBy}`, "cyan"));
  for (const s of apps) badges.append(pill(sourceName(s), "blue"));
  titleWrap.append(
    badges,
    el("div", "detail-meta", `First seen ${formatDateTime(p.firstSeen)} · Last active ${formatRelative(p.lastSeen)}`),
  );
  ident.append(titleWrap);

  const headActions = el("div", "detail-out");
  const forgetBtn = el("button", confirmForget ? "btn danger sm" : "btn ghost sm", confirmForget ? "Confirm forget person" : "Forget profile");
  forgetBtn.type = "button";
  forgetBtn.addEventListener("click", async () => {
    if (!confirmForget) {
      confirmForget = true;
      renderDetail();
      return;
    }
    forgetBtn.disabled = true;
    try {
      await fetch(`/api/profiles/${encodeURIComponent(p.memberNumber ?? devices[0] ?? p.id)}`, { method: "DELETE" });
      confirmForget = false;
      currentDetail = null;
      selectedId = null;
      history.replaceState(null, "", "/app/profiles");
      await loadDirectory();
      renderPlaceholder("Profile and associated events were removed.");
    } catch (err) {
      confirmForget = false;
      renderDetail();
      console.error(err);
    }
  });
  headActions.append(forgetBtn);
  head.append(ident, headActions);

  const tabs = el("div", "detail-tabs");
  for (const [id, label] of [
    ["overview", "Overview"],
    ["timeline", `Timeline (${currentEvents.length})`],
    ["cohorts", `Cohorts (${segments.length})`],
    ["raw", "Raw JSON"],
  ]) {
    const t = el("button", "detail-tab", label);
    t.type = "button";
    t.setAttribute("aria-selected", String(activeTab === id));
    t.addEventListener("click", () => {
      activeTab = id;
      renderDetail();
    });
    tabs.append(t);
  }

  const body = el("div", "detail-body");
  if (activeTab === "overview") {
    const mini = el("div", "mini-stats");
    for (const [k, v] of [
      ["Signals", formatNumber(p.eventCount ?? 0)],
      ["Connected apps", formatNumber(apps.length)],
      ["Linked devices", formatNumber(devices.length)],
      ["Active cohorts", formatNumber(activeSegments.length)],
    ]) {
      const m = el("div", "mini-stat");
      m.append(el("div", "stat-label", k), el("div", "stat-value", v));
      mini.append(m);
    }
    body.append(mini);

    const traitsCard = el("div", "sub-card");
    const th = el("div", "sub-card-head");
    th.append(el("h3", "", "Profile attributes"));
    const tb = el("div", "sub-card-body");
    const entries = Object.entries(attrs);
    if (entries.length) {
      const dl = el("dl", "kv-grid");
      for (const [k, v] of entries) {
        dl.append(el("dt", "", TRAIT_LABELS[k] ?? k), el("dd", "", typeof v === "object" ? JSON.stringify(v) : String(v)));
      }
      tb.append(dl);
    } else {
      tb.append(el("p", "muted text-sm", "No imported or identified traits yet. Import a CSV or send identify traits."));
    }
    traitsCard.append(th, tb);
    body.append(traitsCard);

    const linksCard = el("div", "sub-card");
    const lh = el("div", "sub-card-head");
    lh.append(el("h3", "", "Connected apps & devices"));
    const lb = el("div", "sub-card-body");
    const dl = el("dl", "kv-grid");
    const appDd = el("dd");
    if (apps.length) for (const s of apps) appDd.append(pill(sourceName(s), "blue"));
    else appDd.append(el("span", "muted", "None recorded yet"));

    const devDd = el("dd");
    if (devices.length) for (const v of devices) devDd.append(copyButton(v, v));
    else devDd.append(el("span", "muted", "Server-only profile"));

    dl.append(el("dt", "", "Apps used"), appDd, el("dt", "", "Visitor IDs"), devDd);
    lb.append(dl);
    linksCard.append(lh, lb);
    body.append(linksCard);

    const segCard = el("div", "sub-card");
    const sh = el("div", "sub-card-head");
    sh.append(el("h3", "", "Current cohorts"));
    const sb = el("div", "sub-card-body");
    if (activeSegments.length) {
      const wrap = el("div", "segment-pills");
      for (const s of activeSegments) {
        const a = el("a", "pill tone-indigo", s.name);
        a.href = `/app/cohorts?id=${encodeURIComponent(s.segmentId)}`;
        wrap.append(a);
      }
      sb.append(wrap);
    } else {
      sb.append(el("p", "muted text-sm", "Not currently a member of any cohort."));
    }
    segCard.append(sh, sb);
    body.append(segCard);
  } else if (activeTab === "timeline") {
    if (!currentEvents.length) {
      body.append(el("p", "muted", "No events recorded for this person yet."));
    } else {
      const ul = el("ul", "timeline");
      for (const e of currentEvents) {
        const info = typeInfo(e.type);
        const li = el("li", "timeline-item");
        const dot = el("div", `timeline-dot tone-${info.tone}`);
        dot.append(icon(info.icon, "icon-sm"));

        const content = el("div");
        const top = el("div", "timeline-top");
        top.append(el("span", "timeline-what", describeEvent(e)), el("span", "timeline-when", formatDateTime(e.eventTime)));
        const meta = el("div", "timeline-meta");
        meta.append(el("code", "mono", e.type));
        if (e.sourceId) meta.append(pill(sourceName(e.sourceId), "blue"));
        if (e.visitorId) meta.append(el("span", "", `device ${shortId(e.visitorId)}`));
        const det = el("details");
        det.append(el("summary", "", "Payload"), el("pre", "", JSON.stringify(e.payload ?? {}, null, 2)));
        content.append(top, meta, det);

        li.append(dot, content);
        ul.append(li);
      }
      body.append(ul);
    }
  } else if (activeTab === "cohorts") {
    if (!segments.length) {
      body.append(el("p", "muted", "No cohort membership history."));
    } else {
      const wrap = el("div", "table-wrap");
      const table = el("table");
      table.innerHTML = "<thead><tr><th>Cohort</th><th>Status</th><th>Entered</th><th>Exited</th></tr></thead>";
      const tb = el("tbody");
      for (const s of segments) {
        const tr = el("tr");
        const nameTd = el("td");
        const a = el("a", "table-link", s.name);
        a.href = `/app/cohorts?id=${encodeURIComponent(s.segmentId)}`;
        nameTd.append(a);
        const stTd = el("td");
        stTd.append(pill(s.exitedAt ? "Exited" : "Active", s.exitedAt ? "grey" : "green"));
        tr.append(nameTd, stTd, el("td", "nowrap", formatDateTime(s.enteredAt)), el("td", "nowrap", s.exitedAt ? formatDateTime(s.exitedAt) : "—"));
        tb.append(tr);
      }
      table.append(tb);
      wrap.append(table);
      body.append(wrap);
    }
  } else {
    body.append(el("pre", "", JSON.stringify({ ...currentDetail, events: currentEvents }, null, 2)));
  }

  container.replaceChildren(head, tabs, body);
}

async function selectProfile(id) {
  selectedId = id;
  confirmForget = false;
  history.replaceState(null, "", `/app/profiles?id=${encodeURIComponent(id)}`);
  renderList();
  try {
    const [detail, evRes] = await Promise.all([
      fetchJson(`/api/profiles/${encodeURIComponent(id)}`),
      fetchJson(`/api/profiles/${encodeURIComponent(id)}/events?limit=80`),
    ]);
    currentDetail = detail;
    currentEvents = evRes.events ?? [];
    renderDetail();
  } catch (err) {
    renderPlaceholder(err.message);
  }
}

async function loadDirectory() {
  const [summary, profRes, sourcesRes] = await Promise.all([
    fetchJson("/api/summary"),
    fetchJson("/api/profiles?limit=100"),
    fetchJson("/api/sources"),
  ]);
  sourcesById = new Map((sourcesRes.sources ?? []).map((s) => [s.id, s]));
  renderAppFilter(sourcesRes.sources ?? []);
  profiles = profRes.profiles ?? [];

  renderKpis(document.getElementById("stats"), [
    { label: "Unified profiles", value: summary.profiles, hint: `Synced ${formatRelative(summary.profilesRefreshedAt)}`, iconName: "users" },
    { label: "Identified", value: summary.members, hint: "Matched to an employee or user ID", iconName: "fingerprint" },
    { label: "Anonymous", value: summary.anonymous, hint: "Single or multi-device guests", iconName: "eye" },
    { label: "Apps seen", value: sourcesRes.sources?.filter((s) => s.eventCount > 0).length ?? 0, hint: "Sending live signals into Profiles", iconName: "layers" },
  ]);
  setMenuBadge("directory", profiles.length);
  renderList();
}

const searchBox = document.querySelector(".input-with-icon span");
if (searchBox) searchBox.append(icon("search", "icon-sm"));

document.getElementById("profile-search")?.addEventListener("input", (e) => {
  searchQuery = e.target.value;
  renderList();
});

document.getElementById("identity-filter")?.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  identityFilter = btn.dataset.filter;
  for (const b of document.querySelectorAll("#identity-filter button")) {
    b.setAttribute("aria-pressed", String(b.dataset.filter === identityFilter));
  }
  renderList();
});

document.getElementById("app-filter")?.addEventListener("change", (e) => {
  appFilter = e.target.value;
  renderList();
});

await loadDirectory();
if (selectedId) {
  await selectProfile(selectedId);
} else if (profiles.length) {
  const first = profiles[0];
  await selectProfile(first.memberNumber ?? first.visitorIds?.[0] ?? first.id);
} else {
  renderPlaceholder();
}
