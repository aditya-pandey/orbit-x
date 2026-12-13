// Alerts in the top bar: what changed that someone should look at. Like the
// bell in Adobe Experience Cloud, but about the experience, not the system:
// a journey that really moved, a tracked change with a result, an app that
// went quiet, signals that were refused.
//
// Worked out in the browser from reports the console already has, after the
// page has drawn, and kept for five minutes so moving between pages is free.
// What you have seen is remembered on this browser, per workspace.

import { el, fetchJson, icon } from "/app/console.js";

const KEEP_MS = 5 * 60_000;
const DIMENSIONS = { effort: "Steps", time: "Time on task", completion: "Success rate", speed: "Turnaround", reliability: "Error rate", continuity: "App switches", sentiment: "Satisfaction", inclusion: "Group gap" };
const pts = (n) => `${Math.abs(Math.round(n))} ${Math.abs(Math.round(n)) === 1 ? "pt" : "pts"}`;

async function work() {
  const [index, fixes, signals, unmapped] = await Promise.all([
    fetchJson("/api/ex/index?days=28").catch(() => null),
    fetchJson("/api/ex/fixes").catch(() => null),
    fetchJson("/api/ex/signals?days=7").catch(() => null),
    fetchJson("/api/ex/unmapped?days=7").catch(() => null),
  ]);
  const out = [];
  const clear = (c) => c?.clear && Math.abs(c.diff) >= 0.5;
  // Week of the newest data, so an alert about the same change keeps its id.
  if (index && !index.hidden) {
    const c = index.index?.change;
    if (clear(c)) out.push({ id: `index:${Math.sign(c.diff)}`, tone: c.diff > 0 ? "good" : "poor", title: `Flow ${c.diff > 0 ? "rose" : "fell"} ${pts(c.diff)}`, text: "Against the previous 28 days, more than normal variation", href: "/app" });
    for (const j of index.journeys ?? []) {
      if (!clear(j.change)) continue;
      out.push({
        id: `journey:${j.id}:${Math.sign(j.change.diff)}`, tone: j.change.diff > 0 ? "good" : "poor",
        title: `${j.name} ${j.change.diff > 0 ? "rose" : "fell"} ${pts(j.change.diff)}`,
        text: `Now ${Math.round(j.score)}% of moments flowed, against the previous 28 days`, href: `/app/journeys?id=${encodeURIComponent(j.id)}`,
      });
    }
  }
  for (const f of fixes?.fixes ?? []) {
    if (f.result !== "better" && f.result !== "worse") continue;
    out.push({
      id: `fix:${f.id}:${f.result}`, tone: f.result === "better" ? "good" : "poor",
      title: `${f.name}: ${DIMENSIONS[f.dimension] ?? "the measure"} ${f.result === "better" ? "improved" : "got worse"}`,
      text: `After the ${f.how === "nudge" ? "nudge" : "process change"} started ${new Date(f.startedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`,
      href: "/app/friction",
    });
  }
  if (signals) {
    if (signals.refused) out.push({ id: `refused:${signals.refused}`, tone: "poor", title: `${signals.refused.toLocaleString()} signals refused this week`, text: "They didn't match their contract, so they weren't stored", href: "/app/signals#quarantine" });
    // The file import has no app behind it, so it is often quiet on purpose.
    for (const a of signals.apps ?? []) {
      if (a.total || a.id === "csv-import") continue;
      out.push({ id: `silent:${a.id}`, tone: "warn", title: `${a.name} sent nothing this week`, text: "Check its key and that the kit is switched on", href: "/app/connect" });
    }
  }
  // Tasks apps send that no journey lists: stored, but in no score. The id
  // holds the keys, so a new one shows again even after this was seen.
  const loose = unmapped?.tasks ?? [];
  if (loose.length) {
    const keys = loose.map((t) => t.task).sort();
    const names = keys.slice(0, 3).join(", ") + (keys.length > 3 ? ` and ${keys.length - 3} more` : "");
    out.push({
      id: `unmapped:${keys.join(",")}`, tone: "warn",
      title: `${keys.length} ${keys.length === 1 ? "task" : "tasks"} arriving that no journey lists`,
      text: `${names}. Add ${keys.length === 1 ? "it" : "them"} to a journey so ${keys.length === 1 ? "it counts" : "they count"} in Flow`,
      href: "/app/method#unmapped",
    });
  }
  // Problems first, then good news.
  const rank = { poor: 0, warn: 1, good: 2 };
  return out.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

export function alertsButton(space) {
  const key = `orbit-alerts:${space}`;
  const seenKey = `orbit-alerts-seen:${space}`;
  const read = (k, fallback) => { try { return JSON.parse(sessionStorage.getItem(k) ?? localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
  let seen = new Set(read(seenKey, []));

  let ready = null;
  const load = () => (ready ??= (async () => {
    const kept = read(key, null);
    if (kept && Date.now() - kept.at < KEEP_MS) return kept.items;
    const items = await work();
    try { sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), items })); } catch {}
    return items;
  })());

  const wrap = el("div", "menu alerts");
  const button = el("button", "icon-button");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-expanded", "false");
  const dot = el("span", "alert-count");
  dot.hidden = true;
  button.append(icon("bell"), dot);
  const label = (n) => button.setAttribute("aria-label", n ? `Alerts, ${n} new` : "Alerts");
  label(0);
  button.title = "Alerts";

  const panel = el("div", "menu-list alert-panel");
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Alerts");

  const draw = (items) => {
    const head = el("div", "alert-head");
    head.append(el("strong", "", "Alerts"), el("span", "", "Last 28 days, and this week's signals"));
    const list = el("div", "alert-list");
    for (const item of items) {
      const a = el("a", `alert-item tone-${item.tone}${seen.has(item.id) ? "" : " is-new"}`);
      a.href = item.href;
      const mark = el("span", "alert-mark");
      mark.append(icon(item.tone === "good" ? "trendUp" : item.tone === "warn" ? "clock" : item.id.startsWith("refused") ? "alert" : "trendDown"));
      const words = el("span", "alert-words");
      words.append(el("span", "alert-title", item.title), el("span", "alert-text", item.text));
      a.append(mark, words);
      list.append(a);
    }
    if (!items.length) {
      const none = el("div", "alert-none");
      const badge = el("span", "empty-icon");
      badge.append(icon("check"));
      none.append(badge, el("strong", "", "Nothing needs a look"), el("span", "", "No journey moved more than normal variation, and every app is sending."));
      list.append(none);
    }
    panel.replaceChildren(head, list);
  };

  const show = (open) => {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", async () => {
    if (!panel.hidden) return show(false);
    panel.replaceChildren(el("p", "alert-wait", "Looking for changes…"));
    show(true);
    const items = await load().catch(() => []);
    draw(items);
    // Opening the panel counts as seeing what is in it.
    seen = new Set(items.map((i) => i.id));
    try { localStorage.setItem(seenKey, JSON.stringify([...seen])); } catch {}
    dot.hidden = true;
    label(0);
  });
  document.addEventListener("click", (event) => { if (!wrap.contains(event.target)) show(false); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !panel.hidden) { show(false); button.focus(); } });
  wrap.append(button, panel);

  // Count what is new once the page itself has drawn.
  const count = () => load().then((items) => {
    const fresh = items.filter((i) => !seen.has(i.id)).length;
    dot.hidden = !fresh;
    dot.textContent = fresh > 9 ? "9+" : String(fresh);
    label(fresh);
  }).catch(() => {});
  if ("requestIdleCallback" in window) requestIdleCallback(count, { timeout: 4000 }); else setTimeout(count, 1500);
  return wrap;
}
