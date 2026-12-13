// The panel beside the opportunities: the value now and the task's promise,
// how it has moved, what the data points to, which groups flow least, and two
// ways to start improving it.

import { el, fetchJson } from "/app/console.js";
import { DIMENSIONS, rankedBars } from "/app/charts.js";
import { frictionWords, gainOf, measureText, minutes, pct, readable, targetText, trend } from "/app/ex.js";
import { groupName, labelFor, linkTo, queryOf } from "/app/filters.js";

const sentence = (text) => text.replace(/^./, (c) => c.toUpperCase());
const part = (title, ...nodes) => { const box = el("div", "why-part"); box.append(el("h3", "", title), ...nodes); return box; };

// What the data points to, in the form that suits the measure.
function evidence(t, key, worth) {
  if (key === "completion" && t.stops.shown.length) {
    return part("Drop-off by step", rankedBars(t.stops.shown.slice(0, 4).map((s) => ({ name: sentence(readable(s.step)), value: s.runs }))));
  }
  if (key === "effort" && t.detail.minutes !== null) return part("Average time", el("p", "why-line", `${minutes(t.detail.minutes)}, promise ${targetText("time", t.promise).toLowerCase()}`));
  if (key === "reliability" && worth?.detail.code) return part("Most common error", el("p", "why-line", sentence(readable(worth.detail.code))));
  if (key === "inclusion" && worth) return part("Who is behind", el("p", "why-line", frictionWords(worth).text));
  return null;
}

// The lowest group of each kind, when it is clearly below the average.
function lowest(t) {
  const rows = t.groups.filter((g) => g.by !== "grade").flatMap(({ by, groups }) => {
    const open = groups.filter((g) => g.score !== null);
    if (open.length < 2) return [];
    const worst = open.reduce((a, b) => (b.score < a.score ? b : a));
    return [{ name: labelFor(by, worst.value), sub: groupName(by), value: worst.score, text: pct(worst.score), colour: worst.score < 50 ? "#DE6758" : undefined, gap: t.score - worst.score }];
  }).filter((r) => r.gap > 2).sort((a, b) => b.gap - a.gap).slice(0, 3);
  return rows.length ? part(`Groups that flow least (everyone: ${pct(t.score)})`, rankedBars(rows, { most: 100 })) : null;
}

async function post(url, body) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error?.message ?? "That didn't work.");
  return answer;
}

// at: { task, journeyId, dimension }. changed(): called once tracking starts.
let latest = 0;
export async function why(box, at, filters, { changed }) {
  const mine = ++latest;
  box.classList.add("why");
  box.setAttribute("aria-busy", "true");
  let report;
  try {
    report = await fetchJson(`/api/ex/journeys/${encodeURIComponent(at.journeyId)}?${queryOf(filters)}`);
  } catch (error) {
    if (mine === latest) box.replaceChildren(el("p", "quiet-note", error.message));
    return;
  }
  if (mine !== latest) return; // a later pick has already been drawn
  box.removeAttribute("aria-busy");
  const t = report.transactions.find((x) => x.task === at.task);
  const worth = report.friction.find((f) => f.task === at.task && f.dimension === at.dimension);
  const key = at.dimension, d = t.dims[key];

  const head = el("div", "why-head");
  head.append(el("h2", "", worth ? frictionWords(worth).title : DIMENSIONS[key]), el("p", "", t.name));
  const values = el("dl", "why-values");
  for (const [name, text] of [[DIMENSIONS[key], measureText(key, d.value)], ["Promise", targetText(key, t.promise)], ...(worth && worth.kind !== "unequal" ? [["Miss it", `${pct(worth.figure)} of moments`]] : [])]) {
    const pair = el("div");
    pair.append(el("dt", "", name), el("dd", "", text));
    values.append(pair);
  }
  const parts = [head, values];
  const points = t.weeks.map((w) => ({ end: w.end, value: w.values[key] }));
  if (points.filter((p) => p.value !== null).length > 1) parts.push(part("Last 12 weeks", trend(points, { name: DIMENSIONS[key], height: 150, format: (v) => measureText(key, v, { withUnit: false }), length: filters })));
  parts.push(...[evidence(t, key, worth), lowest(t)].filter(Boolean));

  const foot = el("div", "why-foot");
  if (worth) foot.append(el("p", "", `If every moment kept this promise, Flow ${worth.gain >= 0.05 ? "" : `for ${worth.journey} `}would rise ${gainOf(worth).toFixed(1)} points.`));
  const nudge = el("a", "btn primary", "Create a nudge");
  nudge.href = `/app/nudges?new=${encodeURIComponent(t.name)}&fix=${encodeURIComponent(`${at.task}|${key}`)}`;
  const process = el("button", "secondary", "Track a process change");
  process.type = "button";
  const note = el("small", "", `A nudge is a short message in the app. A process change is made by the team that runs ${t.system}. Either way, results are compared before and after.`);
  process.addEventListener("click", async () => {
    process.disabled = true;
    try {
      await post("/api/ex/fixes", { task: at.task, dimension: key, how: "process" });
      changed();
    } catch (error) {
      process.disabled = false;
      note.textContent = error.message;
      note.setAttribute("role", "alert");
    }
  });
  const buttons = el("div", "why-buttons");
  buttons.append(nudge, process);
  const more = el("a", "why-all", "Open the full task");
  more.href = linkTo("/app/journeys", filters, { id: at.journeyId, task: at.task });
  foot.append(buttons, note, more);
  parts.push(foot);
  box.replaceChildren(...parts);
}
