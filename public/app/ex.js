// What the journey pages share: turning numbers into words, the tooltip, the
// ring, and the line chart. Filters are in filters.js.

import { delay, el, entering, formatNumber } from "/app/console.js";
import { labelFor, lengthOf, linkTo } from "/app/filters.js";

const SVG = "http://www.w3.org/2000/svg";
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  node.append(...children);
  return node;
}

// ---------- Words ----------

export const whole = (n) => (n === null || n === undefined ? "–" : String(Math.round(n)));
const trim = (n) => String(Math.round(n * 10) / 10);

// Words, not just colour: bands from the published method (50 and 70).
export function stateOf(score) {
  if (score === null || score === undefined) return { key: "none", text: "Not measured yet" };
  if (score >= 70) return { key: "good", text: "Good" };
  if (score >= 50) return { key: "mixed", text: "Fair" };
  return { key: "poor", text: "Poor" };
}
// A measure against its target. Its score is 100 at the target and 0 at the
// worst value expected (src/ex/score.ts), so 100 means met. Anything short
// of the target never says "Good", however close it is.
export function targetState(score) {
  if (score === null || score === undefined) return { key: "none", text: "Not measured yet" };
  if (score >= 99.5) return { key: "good", text: "On target" };
  if (score >= 50) return { key: "mixed", text: "Off target" };
  return { key: "poor", text: "Far off target" };
}
export function targetTag(score) {
  const s = targetState(score);
  return el("span", `state state-${s.key}`, s.text);
}
export function stateTag(score, text) {
  const s = stateOf(score);
  return el("span", `state state-${s.key}`, text ?? s.text);
}

export function duration(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  const [n, unit] = hours < 24 ? [trim(hours), "hour"] : [trim(hours / 24), "day"];
  return `${n} ${unit}${n === "1" ? "" : "s"}`;
}
export function minutes(m) {
  return m < 1 ? `${Math.round(m * 60)} sec` : `${trim(m)} min`;
}
export const readable = (code) => code.replace(/_/g, " ").toLowerCase();

const percent = (n) => `${Math.round(n)}%`;
const n1 = (n) => `${trim(n)}`;
// Each kind of problem: its name, the most telling detail, and the value now
// with its target.
const FRICTION = {
  drop_off: (f) => ({ title: "High drop-off", text: f.detail.step ? `${percent(f.detail.stepShare * 100)} leave at “${readable(f.detail.step)}”` : `${formatNumber(f.affected)} tasks not finished`, now: `${percent(f.figure)} succeed`, target: percent(f.target) }),
  redo: (f) => ({ title: "Sent back or rejected", text: `${formatNumber(f.affected)} requests came back`, now: `${percent(f.figure)} succeed`, target: percent(f.target) }),
  slow: (f) => ({ title: "Slow turnaround", text: "Request to decision", now: duration(f.figure), target: duration(f.target) }),
  effort: (f) => ({ title: "Too many steps", text: f.detail.minutes ? `${minutes(f.detail.minutes)} on average` : "", now: `${n1(f.figure)} steps`, target: `${f.target} steps` }),
  errors: (f) => ({ title: "High error rate", text: f.detail.code ? `Mostly “${readable(f.detail.code)}”` : `${formatNumber(f.affected)} tasks hit an error`, now: `${n1(f.figure)}%`, target: `${f.target}%` }),
  switching: (f) => ({ title: "Too many app switches", text: "Moves to other systems", now: `${n1(f.figure)} switches`, target: `${f.target}` }),
  unhappy: (f) => ({ title: "Low satisfaction", text: "Of people asked afterwards", now: percent(f.figure), target: percent(f.target) }),
  unequal: (f) => ({ title: "Gap between groups", text: `${labelFor(f.detail.by, f.detail.group)} scores ${whole(f.detail.groupScore)}, average is ${whole(f.detail.overall)}`, now: `${percent(100 * (1 - f.figure))} behind`, target: "None" }),
};
export const frictionWords = (f) => FRICTION[f.kind](f);
// Points the fix would add: on the index, or on its journey when another
// journey is holding the index down.
export const gainOf = (f) => (f.gain >= 0.05 ? f.gain : f.journeyGain);

// One of the seven measures behind a score, in its own unit.
export function measureText(key, value, { withUnit = true } = {}) {
  if (value === null || value === undefined) return null;
  switch (key) {
    case "effort": return `${trim(value)}${withUnit ? " steps" : ""}`;
    case "completion": return `${Math.round(value)}%`;
    case "speed": return duration(value);
    case "reliability": return `${trim(value)}%`;
    case "continuity": return trim(value);
    case "sentiment": return `${Math.round(value)}%`;
    default: return value >= 0.995 ? "No gap" : `${percent(100 * (1 - value))} behind`;
  }
}
// The same measure's target. goal is a task's published targets.
export function targetText(key, goal) {
  switch (key) {
    case "effort": return `${goal.steps[0]} steps`;
    case "completion": return `${goal.completion[1]}%`;
    case "speed": return duration(goal.hours[0]);
    case "reliability": return `${goal.reliability[1]}%`;
    case "continuity": return String(goal.switches[0]);
    case "sentiment": return `${goal.sentiment[1]}%`;
    default: return "No gap";
  }
}

// ---------- Tooltip ----------

// One tooltip for the whole page, shown on hover and on keyboard focus.
// It fades rather than blinks: is-on, not hidden (orbit.css, Motion).
const tip = el("div", "tip");
document.body.append(tip);
export function showTip(x, y, [title, ...lines]) {
  tip.replaceChildren(el("strong", "", title), ...lines.filter(Boolean).map((l) => { const d = el("div"); d.append(el("span", "", l)); return d; }));
  tip.classList.add("is-on");
  const half = tip.offsetWidth / 2 + 8;
  tip.style.left = `${Math.max(half, Math.min(document.documentElement.clientWidth - half, x)) + scrollX}px`;
  tip.style.top = `${y + scrollY}px`;
}
export const hideTip = () => { tip.classList.remove("is-on"); };
export function hint(node, lines) {
  const show = () => {
    const r = node.getBoundingClientRect();
    showTip(r.left + r.width / 2, r.top, lines());
  };
  node.addEventListener("pointerenter", show);
  node.addEventListener("focus", show);
  node.addEventListener("pointerleave", hideTip);
  node.addEventListener("blur", hideTip);
}

// ---------- The dial: every journey around one ring ----------

const turn = (r, deg) => {
  const a = (deg * Math.PI) / 180;
  return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
};
const wedge = (inner, outer, a, b) => {
  const big = b - a > 180 ? 1 : 0;
  return `M${turn(outer, a)}A${outer} ${outer} 0 ${big} 1 ${turn(outer, b)}L${turn(inner, b)}A${inner} ${inner} 0 ${big} 0 ${turn(inner, a)}Z`;
};

// Each arc is a journey. Width is how much it counts, height is its score.
// The ring opens at half past one, like the orbit mark.
export function dial(report, filters) {
  const INNER = 88, OUTER = 158, GAP = 2.2, OPEN = 16, LEAST = 5;
  const room = 360 - OPEN;
  const total = report.journeys.reduce((n, j) => n + j.importance, 0);
  const raw = report.journeys.map((j) => Math.max(LEAST, (j.importance / total) * room));
  const shrink = room / raw.reduce((a, b) => a + b, 0);
  const root = svg("svg", { viewBox: "-268 -176 536 392", role: "group", "aria-label": "Score of each journey" });
  let from = -45 + OPEN / 2;
  // Journeys not measured yet sit side by side as one quiet band, not a comb
  // of thin slivers. Each keeps its own link and tooltip.
  const unmeasured = (i) => report.journeys[i]?.score === null;
  let band = null;
  report.journeys.forEach((j, i) => {
    const size = raw[i] * shrink;
    const a = from + (unmeasured(i) && unmeasured(i - 1) ? 0 : GAP / 2), b = from + size - (unmeasured(i) && unmeasured(i + 1) ? 0 : GAP / 2);
    from += size;
    if (unmeasured(i)) {
      band ??= a;
      if (!unmeasured(i + 1)) { root.prepend(svg("path", { class: "dial-none", d: wedge(INNER, OUTER, band, b) })); band = null; }
    }
    const link = svg("a", { href: linkTo("/app/journeys", filters, { id: j.id }), "aria-label": `${j.name}: ${j.score === null ? "not measured yet" : `${whole(j.score)} out of 100`}` });
    delay(link, i, report.journeys.length, 420);
    if (j.score !== null) {
      link.append(svg("path", { class: "dial-track", d: wedge(INNER, OUTER, a, b) }));
      link.append(svg("path", { class: `dial-fill${j.score < 50 ? " is-poor" : ""}`, d: wedge(INNER, INNER + (OUTER - INNER) * Math.max(0.03, j.score / 100), a, b) }));
    }
    link.append(svg("path", { class: "dial-hit", d: wedge(INNER - 6, OUTER + 14, a - 1, b + 1) }));
    const middle = (a + b) / 2;
    const side = Math.cos((middle * Math.PI) / 180);
    if (size > 17) {
      const [x, y] = turn(OUTER + 13, middle).split(" ");
      const anchor = side > 0.25 ? "start" : side < -0.25 ? "end" : "middle";
      // Short lines, so the names stay readable beside the ring.
      const lines = j.name.split(" ").reduce((all, word) => (all.length && `${all.at(-1)} ${word}`.length <= 10 ? [...all.slice(0, -1), `${all.at(-1)} ${word}`] : [...all, word]), []);
      const text = svg("text", { class: "dial-label", "text-anchor": anchor });
      lines.forEach((line, n) => text.append(Object.assign(svg("tspan", { x, y: Number(y) + 5 + (Math.abs(side) <= 0.25 ? n + 0.4 : n - (lines.length - 1) / 2) * 22 }), { textContent: line })));
      link.append(text);
    }
    hint(link, () => [j.name, j.score === null ? "Not measured yet" : `${whole(j.score)} out of 100, ${stateOf(j.score).text.toLowerCase()}`, j.critical ? "Critical journey" : ""]);
    root.append(link);
  });
  const score = svg("text", { class: "dial-score", "text-anchor": "middle", y: 14 });
  score.textContent = whole(report.index.score);
  const caption = svg("text", { class: "dial-caption", "text-anchor": "middle", y: 46 });
  caption.textContent = report.index.score === null ? "No score yet" : "out of 100";
  root.append(score, caption);
  const box = el("div", "dial");
  box.append(root);
  return box;
}

// ---------- Trend: one line, weekly, with "now" in amber ----------

const day = (iso) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

// Round numbers for the axis that fit the values, never below zero.
function axis(values) {
  const least = Math.min(...values), most = Math.max(...values);
  const room = Math.max((most - least) * 0.25, most * 0.06, 0.01);
  const rough = (most - least + 2 * room) / 3;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * size).find((v) => v >= rough);
  const low = Math.max(0, Math.floor((least - room) / step) * step);
  const ticks = [low];
  while (ticks.at(-1) < most + room / 2) ticks.push(low + ticks.length * step);
  return ticks;
}

// points: [{ end, value }]. start: draws a line where a fix began. length:
// the filters, so the tooltip can say how many days a point covers.
export function trend(points, { height = 250, name, format = whole, start = null, target = null, length = { days: 28 } } = {}) {
  const box = el("div", "trend");
  const known = points.filter((p) => p.value !== null);
  if (known.length < 2) {
    box.append(el("p", "quiet-note", "Not enough weeks with data yet to draw a line."));
    return box;
  }
  const draw = () => {
    const width = Math.max(220, box.clientWidth);
    const ticks = axis([...known.map((p) => p.value), ...(target === null ? [] : [target])]);
    const widest = Math.max(...ticks.map((t) => format(t).length));
    const M = { top: 18, right: 22 + 7.5 * format(known.at(-1).value).length, bottom: 28, left: 12 + 7 * widest };
    const low = ticks[0], high = ticks.at(-1);
    const x = (i) => M.left + (i / (points.length - 1)) * (width - M.left - M.right);
    const y = (v) => M.top + ((high - v) / (high - low)) * (height - M.top - M.bottom);
    const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${name} by week: from ${format(known[0].value)} to ${format(known.at(-1).value)}` });
    const write = (cls, at, up, text, anchor = "start") => { const t = svg("text", { class: cls, x: at, y: up, "text-anchor": anchor }); t.textContent = text; return t; };
    for (const v of ticks) root.append(svg("line", { class: "trend-grid", x1: M.left, x2: width - M.right, y1: y(v), y2: y(v) }), write("trend-tick", M.left - 8, y(v) + 4, format(v), "end"));
    const every = Math.ceil(points.length / Math.max(2, Math.floor((width - M.left - M.right) / 84)));
    points.forEach((p, i) => {
      if ((points.length - 1 - i) % every === 0) root.append(write("trend-tick", x(i), height - 8, day(p.end), "middle"));
    });
    if (target !== null) root.append(svg("line", { class: "trend-target", x1: M.left, x2: width - M.right, y1: y(target), y2: y(target) }), write("trend-tick", M.left + 4, y(target) - 6, "Target"));
    // A week without data leaves a gap: the line never invents one.
    let d = "", pen = false;
    points.forEach((p, i) => {
      if (p.value === null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`;
      pen = true;
    });
    if (points.every((p) => p.value !== null) && target === null) {
      root.append(svg("defs", {}, svg("linearGradient", { id: "trend-fade", x1: 0, y1: 0, x2: 0, y2: 1 }, svg("stop", { offset: 0, "stop-color": "#4A50C8", "stop-opacity": 0.2 }), svg("stop", { offset: 1, "stop-color": "#4A50C8", "stop-opacity": 0 }))));
      root.append(svg("path", { class: "trend-area", d: `${d}V${height - M.bottom}H${x(0)}Z` }));
    }
    root.append(svg("path", { class: "trend-line", d, pathLength: 1 }));
    if (start) {
      const first = Date.parse(points[0].end), end = Date.parse(points.at(-1).end);
      const sx = M.left + Math.max(0, Math.min(1, (Date.parse(start) - first) / (end - first))) * (width - M.left - M.right);
      const late = sx > width * 0.7;
      root.append(svg("line", { class: "trend-start", x1: sx, x2: sx, y1: M.top - 4, y2: height - M.bottom }), write("trend-tick", late ? sx - 6 : sx + 6, M.top + 4, "Started", late ? "end" : "start"));
    }
    const last = points.at(-1);
    if (last.value !== null) root.append(svg("circle", { class: "trend-now", cx: x(points.length - 1), cy: y(last.value), r: 7 }), write("trend-value", x(points.length - 1) + 12, y(last.value) + 5, format(last.value)));
    const cross = svg("line", { class: "trend-cross", y1: M.top, y2: height - M.bottom, visibility: "hidden" });
    const focus = svg("circle", { class: "trend-focus", r: 5, visibility: "hidden" });
    root.append(cross, focus);
    root.addEventListener("pointermove", (event) => {
      const r = root.getBoundingClientRect();
      const i = Math.max(0, Math.min(points.length - 1, Math.round((((event.clientX - r.left) / r.width) * width - M.left) / ((width - M.left - M.right) / (points.length - 1)))));
      const p = points[i];
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      if (p.value === null) focus.setAttribute("visibility", "hidden");
      else { focus.setAttribute("cx", x(i)); focus.setAttribute("cy", y(p.value)); focus.setAttribute("visibility", "visible"); }
      showTip(r.left + (x(i) / width) * r.width, r.top + ((p.value === null ? M.top : y(p.value)) / height) * r.height, [p.value === null ? "Not enough data" : `${name}: ${format(p.value)}`, `${lengthOf(length)} days to ${day(p.end)}`]);
    });
    root.addEventListener("pointerleave", () => { hideTip(); cross.setAttribute("visibility", "hidden"); focus.setAttribute("visibility", "hidden"); });
    box.replaceChildren(root);
  };
  let drawn = 0;
  entering(box);
  new ResizeObserver(() => {
    if (box.clientWidth === drawn) return;
    drawn = box.clientWidth;
    draw();
  }).observe(box);
  return box;
}
