// Shared helpers for the orbit experience console: icons, formatting, event
// descriptions, safe DOM builders, KPI strips, copy buttons, JSON fetching.

const SVG_NS = "http://www.w3.org/2000/svg";

// Crisp Lucide-style stroke icon paths (24x24 viewBox).
const ICON_PATHS = {
  home: ["M3 10.5L12 3l9 7.5", "M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"],
  activity: ["M22 12h-4l-3 9L9 3l-3 9H2"],
  fingerprint: [
    "M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4",
    "M14 13.12c0 2.38 0 6.38-1 8.88",
    "M17.29 21.02c.12-.6.43-2.3.5-3.02",
    "M2 12a10 10 0 0 1 18-6",
    "M2 16h.01",
    "M21.8 16c.2-2 .131-5.354 0-6",
    "M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2",
    "M8.65 22c.21-.66.45-1.32.57-2",
    "M9 6.8a6 6 0 0 1 9 5.2v2",
  ],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
  layers: ["M12 2L2 7l10 5 10-5-10-5z", "M2 17l10 5 10-5", "M2 12l10 5 10-5"],
  upload: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M17 8l-5-5-5 5", "M12 3v12"],
  send: ["M22 2L11 13", "M22 2l-7 20-4-9-9-4 20-7z"],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
  chart: ["M3 3v18h18", "M7 16l4-4 4 3 5-6"],
  sparkles: ["M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z", "M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"],
  journey: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M21 21l-4.35-4.35"],
  plus: ["M12 5v14", "M5 12h14"],
  copy: ["M9 9h10v10H9z", "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"],
  check: ["M20 6L9 17l-5-5"],
  external: ["M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6", "M15 3h6v6", "M10 14L21 3"],
  logout: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "M16 17l5-5-5-5", "M21 12H9"],
  menu: ["M3 6h18", "M3 12h18", "M3 18h18"],
  refresh: ["M21 12a9 9 0 1 1-2.64-6.36", "M21 3v6h-6"],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  clock: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"],
  zap: ["M13 2L3 14h9l-1 8 10-12h-9l1-8z"],
  alert: ["M12 9v4", "M12 17h.01", "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"],
  arrowRight: ["M5 12h14", "M13 5l7 7-7 7"],
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6"],
  play: ["M6 4l14 8-14 8V4z"],
  stop: ["M6 6h12v12H6z"],
  eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  mouse: ["M4 4l7.07 17 2.51-7.39L21 11.07 4 4z"],
  mail: ["M3 5h18v14H3z", "M3 6l9 7 9-7"],
  chevronDown: ["M6 9l6 6 6-6"],
  branch: ["M6 3v18", "M6 9c0 3 3 4 6 4h3", "M15 10l3 3-3 3"],
  flag: ["M5 21V4", "M5 4h12l-2 4 2 4H5"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
};

export function icon(name, className = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className ? `icon ${className}` : "icon");
  for (const d of ICON_PATHS[name] ?? ICON_PATHS.activity) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

// Friendly name, colour tone, and icon for every event type.
const EVENT_TYPES = {
  "screen.viewed":      { label: "Screen view", tone: "cyan", icon: "eye" },
  "task.started":       { label: "Task started", tone: "blue", icon: "play" },
  "task.completed":     { label: "Task completed", tone: "green", icon: "check" },
  "task.abandoned":     { label: "Task drop-off", tone: "amber", icon: "alert" },
  "flow.step":          { label: "Flow step", tone: "indigo", icon: "layers" },
  "approval.decided":   { label: "Approval decided", tone: "indigo", icon: "check" },
  "request.committed":  { label: "Approval committed", tone: "green", icon: "zap" },
  "leave.applied":      { label: "Leave applied", tone: "blue", icon: "activity" },
  "leave.decided":      { label: "Leave decided", tone: "green", icon: "check" },
  "meeting.booked":     { label: "Meeting booked", tone: "indigo", icon: "activity" },
  "meeting.cancelled":  { label: "Meeting cancelled", tone: "amber", icon: "stop" },
  "nudge.displayed":    { label: "Nudge shown", tone: "purple", icon: "sparkles" },
  "nudge.clicked":      { label: "Nudge click", tone: "indigo", icon: "mouse" },
  "pulse.answered":     { label: "Micro-pulse", tone: "green", icon: "check" },
  "experiment.exposed": { label: "Experiment exposed", tone: "purple", icon: "zap" },
  "profile.updated":    { label: "Profile updated", tone: "green", icon: "users" },
  "page.viewed":        { label: "Page view", tone: "cyan", icon: "eye" },
  "link.clicked":       { label: "Link click", tone: "indigo", icon: "mouse" },
  "form.submitted":     { label: "Form submitted", tone: "purple", icon: "zap" },
  "user.identified":    { label: "Identified", tone: "blue", icon: "fingerprint" },
  "offer.displayed":    { label: "Nudge shown", tone: "purple", icon: "sparkles" },
  "offer.clicked":      { label: "Nudge click", tone: "indigo", icon: "mouse" },
  "smoke.test":         { label: "Smoke test", tone: "grey", icon: "activity" },
};

// Dynamic schemas loaded from /api/schemas populate labels for any configured app.
fetch("/api/schemas")
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    for (const s of data?.schemas ?? []) {
      if (!EVENT_TYPES[s.type]) {
        const cap = s.labelSingular ? s.labelSingular.charAt(0).toUpperCase() + s.labelSingular.slice(1) : s.type;
        EVENT_TYPES[s.type] = { label: cap, tone: "blue", icon: "activity" };
      }
    }
  })
  .catch(() => {});

export function typeInfo(type) {
  return EVENT_TYPES[type] ?? { label: type, tone: "grey", icon: "activity" };
}

export function describeEvent(event) {
  const payload = event.payload ?? {};
  switch (event.type) {
    case "screen.viewed": return `Viewed ${payload.screen}`;
    case "task.started": return `Started task "${payload.task}"`;
    case "task.completed": return `Completed "${payload.task}" in ${payload.clicks} clicks (${Math.round((payload.ms ?? 0) / 100) / 10}s)`;
    case "task.abandoned": return `Dropped off "${payload.task}" at ${payload.atStep}`;
    case "flow.step": return `Reached step "${payload.step}" in ${payload.flow}`;
    case "approval.decided": return `${payload.undone ? "Undid" : "Decided"} ${payload.action} on ${payload.source}`;
    case "request.committed": return `Committed ${payload.action} on ${payload.source} (${Math.round((payload.msToDecide ?? 0) / 1000)}s)`;
    case "nudge.displayed": return `Shown nudge in ${payload.placement}`;
    case "nudge.clicked": return `Clicked nudge in ${payload.placement}`;
    case "pulse.answered": return `Micro-pulse for "${payload.task}": ${payload.helpful ? "helpful" : "needs work"}`;
    case "experiment.exposed": return `Experiment ${payload.experimentKey}: ${payload.variant}`;
    case "page.viewed": return payload.title ? `Viewed "${payload.title}" (${payload.url})` : `Viewed ${payload.url}`;
    case "link.clicked": return payload.text ? `Clicked "${payload.text}" (${payload.url})` : `Clicked ${payload.url}`;
    case "form.submitted": return `Submitted form "${payload.formId}"`;
    case "user.identified": return `Identified as ${payload.customerId}`;
    case "offer.displayed": return `Displayed nudge in ${payload.placement}`;
    case "offer.clicked": return `Clicked nudge in ${payload.placement}`;
    case "smoke.test": return "Automated verification event";
    default: {
      const pairs = Object.entries(payload).map(([k, v]) => `${k}: ${v}`).join(" · ");
      const label = typeInfo(event.type).label;
      return pairs ? `${label} (${pairs})` : label;
    }
  }
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function pill(text, tone) {
  return el("span", `pill tone-${tone}`, text);
}

export function shortId(id) {
  return id ? String(id).slice(0, 8) : "—";
}

export function formatNumber(n) {
  return typeof n === "number" ? n.toLocaleString() : String(n ?? "—");
}

export function formatTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function formatDateTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function formatRelative(iso) {
  if (!iso) return "—";
  const diffSec = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return formatDateTime(iso);
}

export function copyButton(value, display = value) {
  const btn = el("button", "copy-pill");
  btn.type = "button";
  btn.title = `Copy ${value}`;
  const label = el("span", "", display);
  const ic = icon("copy", "icon-sm");
  btn.append(label, ic);
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(String(value));
      btn.classList.add("copied");
      label.textContent = "Copied";
      ic.replaceWith(icon("check", "icon-sm"));
      setTimeout(() => {
        btn.classList.remove("copied");
        label.textContent = display;
        btn.lastElementChild.replaceWith(icon("copy", "icon-sm"));
      }, 1400);
    } catch {
      // Clipboard blocked in insecure context; ignore quietly.
    }
  });
  return btn;
}

export async function fetchJson(url) {
  const response = await fetch(url);
  if (response.status === 401) {
    location.assign(`/app/login?next=${encodeURIComponent(location.pathname + location.search)}`);
    throw new Error("signed out");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
  return body;
}

export function renderKpis(container, items) {
  container.replaceChildren(...items.map(({ label, value, hint, iconName }) => {
    const tile = el("div", "card stat");
    const top = el("div", "stat-top");
    top.append(el("div", "stat-label", label));
    if (iconName) {
      const wrap = el("span", "stat-icon");
      wrap.append(icon(iconName, "icon-sm"));
      top.append(wrap);
    }
    tile.append(top, el("div", "stat-value", formatNumber(value)), el("div", "stat-hint", hint));
    return tile;
  }));
}

// The workspace headline numbers (Overview only). /api/summary counts real
// traffic only, so these agree with every product page; each hint says the
// scope, and how much test traffic was left out.
export function renderStats(container, summary) {
  renderKpis(container, [
    { label: "Signals", value: summary.events, hint: `All time, real traffic · ${formatNumber(summary.testEvents)} test excluded`, iconName: "activity" },
    { label: "Profiles", value: summary.profiles, hint: `All time · synced ${formatRelative(summary.profilesRefreshedAt)}`, iconName: "users" },
    { label: "Identified", value: summary.members, hint: "Stitched to an employee or user ID", iconName: "fingerprint" },
    { label: "Quarantined", value: summary.rejectedLast24h, hint: `Last 24 hours · ${formatNumber(summary.rejected)} all time`, iconName: "alert" },
  ]);
}

export function setLive(ok, labelOverride) {
  const live = document.getElementById("live");
  if (!live) return;
  live.className = ok ? "live ok" : "live down";
  live.lastElementChild.textContent = labelOverride ?? (ok ? `Live · ${formatTime(new Date().toISOString())}` : "Disconnected");
}

// Runs task repeatedly with non-overlapping setTimeout. Returns a controller
// allowing callers to pause/resume or trigger an immediate refresh.
export function pollForever(task, intervalMs) {
  let timer = null;
  let paused = false;
  let running = false;

  async function run() {
    if (running) return;
    running = true;
    clearTimeout(timer);
    try {
      await task();
      setLive(true);
    } catch (error) {
      console.error(error);
      setLive(false);
    } finally {
      running = false;
      if (!paused) timer = setTimeout(run, intervalMs);
    }
  }

  run();

  return {
    trigger: () => run(),
    setPaused(next) {
      paused = next;
      if (paused) {
        clearTimeout(timer);
        setLive(true, "Paused");
      } else {
        run();
      }
    },
    isPaused: () => paused,
  };
}
