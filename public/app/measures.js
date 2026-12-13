// The standard measures, named the way any analytics tool names them, with
// their units, and the card that charts them: pick a number, see it over time.

import { el, formatNumber } from "/app/console.js";
import { duration, explain, hint, minutes, term, trend, whole } from "/app/ex.js";
import { beforeName } from "/app/filters.js";

const percent = (v) => `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)}%`;
// lower: a fall is good news.
export const MEASURES = {
  success: { name: "Success rate", format: percent, about: "Tasks finished, and not sent back or rejected", unit: "pts" },
  steps: { name: "Avg. steps", format: (v) => v.toFixed(1), about: "Taps or clicks to finish a task (ACT: average clicks per task)", lower: true },
  minutes: { name: "Avg. time", format: minutes, about: "Active time to finish a task (ACTT: average time per task)", lower: true },
  turnaround: { name: "Turnaround", format: duration, about: "Request to decision. 3 in 4 are answered within this", lower: true },
  errors: { name: "Error rate", format: percent, about: "Tasks where an error was shown", lower: true, unit: "pts" },
  satisfaction: { name: "Satisfaction", format: percent, about: "Said yes when asked if it went smoothly", unit: "pts" },
};
export const ABOUT_TASKS = "Every time someone started one of the tracked tasks";

const signed = (n, text) => `${n > 0 ? "+" : "−"}${text}`;
// How a measure moved. Coloured only when the move is bigger than chance.
export function change(key, now, before) {
  if (!now || !before) return { text: "No earlier data", tone: "" };
  const { lower, unit } = MEASURES[key];
  const diff = now.value - before.value;
  const size = unit ? Math.abs(diff) : Math.abs((100 * diff) / before.value);
  const text = size < (unit ? 0.05 : 0.5) ? "No change" : signed(diff, unit ? `${size.toFixed(1)} ${unit}` : `${Math.round(size)}%`);
  const sure = Math.abs(diff) > Math.hypot(now.noise, before.noise);
  return { text, tone: !sure ? "" : (diff > 0) === Boolean(lower) ? "is-worse" : "is-better" };
}
export function scoreChange(c) {
  if (!c) return { text: "No earlier data", tone: "" };
  const size = Math.abs(c.diff);
  return { text: size < 0.5 ? "No change" : signed(c.diff, `${Math.round(size)} ${Math.round(size) === 1 ? "pt" : "pts"}`), tone: !c.clear ? "" : c.diff > 0 ? "is-better" : "is-worse" };
}
export function changeTag({ text, tone }) {
  const tag = el("span", `delta ${tone}`, text);
  hint(tag, () => [text, tone === "is-better" ? "A real improvement" : tone === "is-worse" ? "A real decline" : "Within normal variation"]);
  return tag;
}

// report: { metrics: { now, before }, trend, score, change, kpis }. Picking a
// measure redraws the chart under it. Flow, Delivery and Ease are shares of
// moments; the rest are the plain measures, in their own units.
// compact: the measures as tabs with their names only, and the chosen one's
// value in the chart title (Overview, where the ring already gives the score).
const share = (n) => (n === null || n === undefined ? "–" : `${Math.round(n)}%`);
const KPIS = {
  delivery: { name: "Delivery", about: "Moments right first time and on time: F and O" },
  ease: { name: "Ease", about: "Moments that were light and done without help: L and W" },
};

const TERM_OF = { score: "flow", delivery: "delivery", ease: "ease" };

export function measuresCard(report, filters, { scoreName = "Flow", compact = false } = {}) {
  const box = el("section", `block measures${compact ? " is-compact" : ""}`);
  const row = el("div", compact ? "measure-tabs" : "measure-row");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Pick a measure to chart");
  const chart = el("div", "measure-chart");
  const { now, before } = report.metrics;
  const items = [
    { key: "score", name: scoreName, value: share(report.score), change: scoreChange(report.change), about: "Share of moments that flowed: first time right, light, on time, and not rated unhappy", ready: report.score !== null, format: share },
    ...Object.entries(KPIS).filter(([key]) => report.kpis?.[key]).map(([key, k]) => ({ key, name: k.name, value: share(report.kpis[key].value), change: scoreChange(report.kpis[key].change), about: k.about, ready: report.kpis[key].value !== null, format: share })),
    ...Object.entries(MEASURES).map(([key, m]) => ({ key, name: m.name, value: now?.[key] ? m.format(now[key].value) : "–", change: change(key, now?.[key], before?.[key]), about: m.about, ready: Boolean(now?.[key]) })),
  ];
  const pick = (key) => {
    for (const b of row.children) b.setAttribute("aria-pressed", String(b.dataset.key === key));
    const m = MEASURES[key];
    const item = items.find((i) => i.key === key);
    const points = report.trend.map((p) => ({ end: p.end, value: m ? p.metrics?.[key] ?? null : key === "score" ? p.score : p[key] ?? null }));
    const title = el("div", "measure-title");
    // Flow, Delivery and Ease are new words, so their name explains itself.
    const word = TERM_OF[key];
    const heading = el("h2");
    heading.append(word ? term(item.name, word) : item.name, ", last 12 weeks");
    if (compact) {
      const now = el("p", "measure-now");
      now.append(el("strong", "", item.value), " now, ");
      now.append(el("span", `delta ${item.change.tone}`, item.change.text.replace(/^No earlier data$/, "nothing earlier to compare")));
      if (item.change.text !== "No change" && item.change.text !== "No earlier data") now.append(` on the ${beforeName(filters)}`);
      title.append(heading, now);
    } else title.append(heading, el("p", "", `${item.about}.`));
    chart.replaceChildren(title, trend(points, { name: item.name, height: 264, format: m?.format ?? item.format ?? whole, length: filters }));
  };
  for (const item of items) {
    const b = el("button", "measure");
    b.type = "button";
    b.dataset.key = item.key;
    b.disabled = !item.ready;
    if (compact) { b.className = "measure-tab"; b.append(item.name); }
    else b.append(el("span", "measure-name", item.name), el("strong", "", item.value), el("span", `delta ${item.change.tone}`, item.change.text));
    if (TERM_OF[item.key]) explain(b, TERM_OF[item.key]); else hint(b, () => [item.name, item.about]);
    b.addEventListener("click", () => pick(item.key));
    row.append(b);
  }
  const note = el("p", "measure-note", now ? `${formatNumber(now.tasks)} tasks by ${formatNumber(now.people)} people. Changes are against the ${beforeName(filters)}; green and red mean a real change, grey is normal variation.` : "");
  box.append(row, chart, note);
  pick((items.find((i) => i.ready) ?? items[0]).key);
  return box;
}
