// Charts shared by the pages. Plain SVG and HTML, no library. Every mark has a
// tooltip, every chart has a text description, and colour never works alone.

import { delay, el, entering, formatNumber, icon } from "/app/console.js";
import { hideTip, hint, showTip, svg, whole } from "/app/ex.js";
import { isDark } from "/app/theme.js";

// Apps keep one colour everywhere, whatever else is on the chart. Checked for
// colour-blind separation with the order below.
// Checked as a set (dataviz validate_palette.js, every pair, light surface):
// each pair stays apart for normal and colour-blind vision, and every colour
// clears 3:1 on white. Kiosk was violet and server cyan until 12 Dec 2026:
// violet sat too close to web indigo, and cyan was nearly the phone's teal.
const APP_COLOURS = { web: "#3D43C9", mobile: "#0E9C8C", kiosk: "#E0702A", neev: "#B23A6B", server: "#7A6A12" };
export function appColour(id) {
  if (/neev/.test(id)) return APP_COLOURS.neev;
  if (/server|bff/.test(id)) return APP_COLOURS.server;
  if (/kiosk/.test(id)) return APP_COLOURS.kiosk;
  if (/mobile|phone/.test(id)) return APP_COLOURS.mobile;
  if (/web/.test(id)) return APP_COLOURS.web;
  return "#7A7F9C";
}

// The three ways people reach an app, and the measures behind the FLOW checks.
export const CHANNELS = [{ key: "web", name: "Web" }, { key: "mobile", name: "Phone" }, { key: "kiosk", name: "Kiosk" }].map((c) => ({ ...c, colour: appColour(c.key) }));
// The keys are the method's; the names are the ones analytics tools use.
export const DIMENSIONS = { effort: "Steps", time: "Time on task", completion: "Success rate", speed: "Turnaround", reliability: "Error rate", continuity: "App switches", sentiment: "Satisfaction", inclusion: "Group gap" };
export const ABOUT = {
  effort: "Average steps to finish", time: "Active time to finish", completion: "Finished in one go: not sent back, not tried again", speed: "Request to decision. 3 in 4 are answered within this",
  reliability: "Tasks where an error was shown", continuity: "Moves to another app or system on the way", sentiment: "Said yes when asked if it went smoothly", inclusion: "How far the group that flows least is behind everyone",
};

// ---------- Colour for a score: coral through grey to indigo ----------

// Each mode has its own stops (dataviz: dark mode is chosen, not flipped).
// On dark, low and high are the bright ends and the middle sinks into the
// canvas. The CSS key ramps use the same values (--ramp-*, --amount-*).
const STOPS = {
  light: [[25, [222, 103, 88]], [50, [246, 205, 197]], [62, [238, 239, 245]], [75, [186, 191, 240]], [95, [61, 67, 201]]],
  dark: [[25, [240, 128, 111]], [50, [122, 58, 53]], [62, [42, 45, 69]], [75, [63, 69, 146]], [95, [140, 146, 246]]],
};
function mix(value, stops) {
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [a, from] = stops[i - 1], [b, to] = stops[i];
    if (value <= b) return from.map((c, k) => Math.round(c + ((to[k] - c) * (value - a)) / (b - a)));
  }
  return stops.at(-1)[1];
}
const paint = (node, rgb) => {
  node.style.background = `rgb(${rgb.join(" ")})`;
  const [r, g, b] = rgb.map((c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  // Whichever of white and ink reads better on this colour.
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  node.style.color = light > 0.24 ? "#0C0E2A" : light > 0.179 ? "#000000" : "#FFFFFF";
};
const mode = () => (isDark() ? "dark" : "light");
export const paintScore = (node, score) => { node.dataset.paint = `score:${score}`; paint(node, mix(score, STOPS[mode()])); };
// Amount: one hue, faint to strong.
const AMOUNT = {
  light: [[0, [243, 244, 252]], [0.5, [146, 152, 228]], [1, [35, 40, 160]]],
  dark: [[0, [34, 38, 79]], [0.5, [75, 81, 168]], [1, [160, 166, 250]]],
};
export const paintAmount = (node, share) => { node.dataset.paint = `amount:${share}`; paint(node, mix(share, AMOUNT[mode()])); };
// Repaint cells already on the page when the mode changes.
document.addEventListener("ox-theme", () => {
  for (const node of document.querySelectorAll("[data-paint]")) {
    const [kind, value] = node.dataset.paint.split(":");
    (kind === "score" ? paintScore : paintAmount)(node, Number(value));
  }
});

export function scoreKey() {
  const box = el("div", "key");
  const ramp = el("span", "key-ramp");
  box.append(el("span", "", "Low"), ramp, el("span", "", "High"));
  return box;
}

// ---------- A grid of scores ----------

// rows: [{ name, sub, href, total, cells: [score|null] }]
// yesNo: cells say measured or not, with a tick, instead of a score.
// onPick(row, columnIndex): makes every measured cell a button.
export function scoreGrid({ corner, columns, rows, totalName = "Score", totalUnit = "", tip, yesNo = false, onPick, about }) {
  const wrap = el("div", "grid-wrap");
  const table = el("table", yesNo ? "grid is-yesno" : "grid");
  const head = el("tr");
  head.append(el("th", "", corner), el("th", "grid-total", totalName), ...columns.map((c, i) => {
    const th = el("th", "", c);
    if (about) hint(th, () => [c, about[i]]);
    return th;
  }));
  const body = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    const name = el("th");
    name.scope = "row";
    const label = el(row.href ? "a" : "span", "grid-name", row.name);
    if (row.href) label.href = row.href;
    name.append(label);
    if (row.sub) name.append(el("small", "", row.sub));
    const total = el("td", "grid-total", `${whole(row.total)}${totalUnit}`);
    tr.append(name, total);
    row.cells.forEach((score, i) => {
      const td = el("td");
      const open = onPick && score !== null && score !== undefined;
      const cell = el(open ? "button" : "span", "cell", score === null || score === undefined ? "" : whole(score));
      if (open) {
        cell.type = "button";
        cell.dataset.pick = `${row.key}|${i}`;
        cell.setAttribute("aria-label", `${row.name}, ${columns[i]}: ${whole(score)}. Show why`);
        cell.addEventListener("click", () => onPick(row, i));
        if (row.marks?.[i]) cell.classList.add("is-tracked");
      }
      if (score === null || score === undefined) {
        cell.classList.add("is-empty");
        cell.append(el("span", "visually-hidden", "not measured"));
      } else if (yesNo) {
        cell.classList.add("is-yes");
        cell.replaceChildren(icon("check"), el("span", "visually-hidden", "measured"));
      } else paintScore(cell, score);
      hint(cell, () => tip?.(row, i, score) ?? [`${row.name}: ${columns[i]}`, score === null || score === undefined ? "Not measured" : `${whole(score)}%`]);
      td.append(cell);
      tr.append(td);
    });
    body.append(tr);
  }
  const thead = el("thead");
  thead.append(head);
  table.append(thead, body);
  wrap.append(table);
  return wrap;
}

// ---------- Weekday by hour ----------

// One cell per weekday and hour, darker where busier, with the busiest cell
// ringed. Totals sit along the top (each hour) and the right (each day), so
// "busiest day" and "busiest hour" read without adding up cells. Night hours
// with nothing in them are left out and named underneath.
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const hourName = (h) => `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
const sumOf = (values) => values.reduce((n, v) => n + (v ?? 0), 0);
export function weekGrid(week, noun = "tasks") {
  const most = Math.max(1, ...week.flat().filter((n) => n !== null));
  // Quiet hours at either end of the day are left out while, together, they
  // hold under 1% of the week; the note underneath says how many they held.
  const hourSum = (h) => sumOf(week.map((d) => d[h]));
  const all = Math.max(1, sumOf(week.flat()));
  let first = 0, last = 23, cut = 0;
  for (;;) {
    const a = hourSum(first), b = hourSum(last);
    const next = a <= b ? a : b;
    if (last - first < 6 || cut + next >= all / 100) break;
    cut += next;
    if (a <= b) first++; else last--;
  }
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const byHour = hours.map((h) => sumOf(week.map((d) => d[h])));
  const byDay = week.map((d) => sumOf(d));
  const topHour = Math.max(1, ...byHour), topDay = Math.max(1, ...byDay);
  let peak = { n: -1 };
  week.forEach((d, i) => hours.forEach((h) => { if (d[h] !== null && d[h] > peak.n) peak = { n: d[h], d: i, h }; }));

  const box = el("div", "week-box");
  const grid = el("div", "week");
  grid.style.setProperty("--hours", hours.length);
  grid.setAttribute("role", "img");
  grid.setAttribute("aria-label", `${noun} by weekday and hour. Busiest: ${DAYS[peak.d] ?? ""} ${peak.n > 0 ? hourName(peak.h) : ""}. Busiest day: ${DAYS[byDay.indexOf(topDay)]}.`);
  // Top row: each hour's total across the week.
  grid.append(el("span"));
  hours.forEach((h, i) => {
    const col = el("span", "week-col");
    const bar = el("i");
    bar.style.height = `${Math.max(4, (100 * byHour[i]) / topHour)}%`;
    delay(bar, i, hours.length);
    col.append(bar);
    hint(col, () => [`${hourName(h)}, all week`, `${formatNumber(byHour[i])} ${noun}`]);
    grid.append(col);
  });
  grid.append(el("span", "week-total week-total-head", "Total"));
  week.forEach((day, d) => {
    grid.append(el("span", "week-day", DAYS[d]));
    for (const h of hours) {
      const n = day[h];
      const cell = el("i", n === null ? "is-hidden" : n === 0 ? "is-none" : "");
      delay(cell, hours.indexOf(h) + d, hours.length + 6);
      if (n) paintAmount(cell, 0.12 + (0.88 * n) / most);
      if (d === peak.d && h === peak.h && peak.n > 0) cell.classList.add("is-peak");
      hint(cell, () => [`${DAYS[d]}, ${hourName(h)}`, n === null ? "Fewer than 10 people" : `${formatNumber(n)} ${noun}`]);
      grid.append(cell);
    }
    const total = el("span", "week-total");
    const track = el("span", "week-track");
    const fill = el("i");
    fill.style.width = `${Math.max(2, (100 * byDay[d]) / topDay)}%`;
    track.append(fill);
    total.append(track, el("span", "week-sum", formatNumber(byDay[d])));
    hint(total, () => [`${DAYS[d]}, all day`, `${formatNumber(byDay[d])} ${noun}`]);
    grid.append(total);
  });
  grid.append(el("span"));
  const every = hours.length > 18 ? 6 : 3;
  for (const h of hours) grid.append(el("span", "week-hour", h % every === 0 ? hourName(h) : ""));
  grid.append(el("span", "week-total"));

  const key = el("div", "week-key");
  const ramp = el("span", "week-ramp");
  const hidden = el("span", "week-swatch");
  key.append(el("span", "", "0"), ramp, el("span", "", formatNumber(most)), el("span", "week-gap"), hidden, el("span", "", "Under 10 people"));
  if (first > 0 || last < 23) {
    const from = hourName((last + 1) % 24), to = hourName(first);
    key.append(el("span", "week-cut", `${from} to ${to} not shown: ${formatNumber(cut)} ${noun} (${cut / all < 0.005 ? "under 1" : Math.round((100 * cut) / all)}%)`));
  }
  box.append(grid, key);
  return box;
}

// ---------- Size-aware SVG ----------

function responsive(className, draw) {
  const box = el("div", `chart ${className}`);
  let drawn = 0;
  entering(box);
  new ResizeObserver(() => {
    if (!box.clientWidth || box.clientWidth === drawn) return;
    drawn = box.clientWidth;
    box.replaceChildren(draw(drawn));
  }).observe(box);
  return box;
}
const label = (className, x, y, text, anchor = "middle") => {
  const t = svg("text", { class: className, x, y, "text-anchor": anchor });
  t.textContent = text;
  return t;
};
export const dayName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
function niceTop(n) {
  const step = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((k) => k * step).find((v) => v >= n) ?? n;
}

export function legend(series) {
  const box = el("div", "legend");
  for (const s of series) {
    const item = el("span");
    const dot = el("i");
    dot.style.background = s.colour;
    item.append(dot, s.name);
    box.append(item);
  }
  return box;
}

// ---------- Each day: the total, or one line per part ----------

// rows: [{ day, <key>: n|null }], series: [{ key, name, colour }]
// Total: one column a day with a 7-day average line, weekends shaded, and
// today (still filling up) drawn lighter. Split: one line per series on the
// same axis, named at the right end. Hover any day for every number.
const localToday = () => new Date().toLocaleDateString("en-CA");
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
export function dailyChart(rows, series, { height = 260, noun = "Tasks", splitName = "By device" } = {}) {
  const totals = rows.map((r) => series.reduce((n, s) => n + (r[s.key] ?? 0), 0));
  const partial = rows.at(-1)?.day === localToday();
  const full = partial ? rows.length - 1 : rows.length;
  const average = rows.map((_, i) => (i >= 6 && i < full ? totals.slice(i - 6, i + 1).reduce((a, b) => a + b, 0) / 7 : null));
  const valueOf = (r, s) => (r[s.key] === null ? "under 10 people" : formatNumber(r[s.key] ?? 0));
  const lines = (r, i) => [
    `${dayName(r.day)}${isWeekend(r.day) ? ", weekend" : ""}${partial && i === rows.length - 1 ? ", so far" : ""}`,
    `Total: ${formatNumber(totals[i])}`,
    ...series.map((s) => `${s.name}: ${valueOf(r, s)}`),
    average[i] !== null ? `7-day average: ${formatNumber(Math.round(average[i]))}` : "",
  ];
  let mode = "total";
  const box = el("div", "daily");
  const head = el("div", "daily-head");
  const key = el("div", "legend");
  const switcher = el("div", "segmented daily-switch");
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", "Show");
  const plot = el("div");
  const choices = [["total", "Total"], ["split", splitName]].map(([id, name]) => {
    const b = el("button", "", name);
    b.type = "button";
    b.addEventListener("click", () => { mode = id; draw(); });
    return [id, b];
  });
  switcher.append(...choices.map(([, b]) => b));
  head.append(key, switcher);
  box.append(head, plot);

  const swatch = (className, colour) => { const i = el("i", className); if (colour) i.style.background = colour; return i; };
  function drawKey() {
    const items = mode === "total"
      ? [[swatch("", "var(--mark)"), `${noun} a day`], ...(average.some((v) => v !== null) ? [[swatch("is-line"), "7-day average"]] : []), [swatch("is-band"), "Weekend"]]
      : [...series.map((s) => [swatch("", s.colour), s.name]), [swatch("is-band"), "Weekend"]];
    key.replaceChildren(...items.map(([mark, text]) => { const span = el("span"); span.append(mark, text); return span; }));
    for (const [id, b] of choices) b.setAttribute("aria-pressed", String(id === mode));
  }

  function draw() {
    drawKey();
    plot.replaceChildren(responsive("daily-plot", (width) => {
      const split = mode === "split";
      const M = { top: 12, right: split ? 86 : 8, bottom: 26, left: 40 };
      const values = split ? series.flatMap((s) => rows.slice(0, full).map((r) => r[s.key] ?? 0)) : totals;
      const top = niceTop(Math.max(1, ...values));
      const bottom = height - M.bottom;
      const y = (v) => M.top + (1 - v / top) * (bottom - M.top);
      const slot = (width - M.left - M.right) / rows.length;
      const mid = (i) => M.left + i * slot + slot / 2;
      const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${noun} by day, ${dayName(rows[0].day)} to ${dayName(rows.at(-1).day)}. ${split ? `One line for each: ${series.map((s) => s.name).join(", ")}.` : `Busiest day ${dayName(rows[totals.indexOf(Math.max(...totals))].day)}, ${formatNumber(Math.max(...totals))}.`}` });
      rows.forEach((r, i) => { if (isWeekend(r.day)) root.append(svg("rect", { class: "daily-weekend", x: M.left + i * slot, y: M.top, width: slot, height: bottom - M.top })); });
      for (const v of [0, top / 2, top]) root.append(svg("line", { class: "axis", x1: M.left, x2: width - M.right, y1: y(v), y2: y(v) }), label("tick", M.left - 8, y(v) + 4, formatNumber(v), "end"));
      if (!split) {
        const bar = Math.max(2, Math.min(22, slot - Math.max(2, slot * 0.28)));
        rows.forEach((r, i) => {
          const h = Math.max(0, bottom - y(totals[i]));
          if (!h) return;
          const x = mid(i) - bar / 2, to = bottom - h, round = Math.min(4, bar / 2, h);
          const column = svg("path", { class: `daily-bar${partial && i === rows.length - 1 ? " is-partial" : ""}`, d: `M${x} ${bottom}V${to + round}q0 ${-round} ${round} ${-round}h${bar - 2 * round}q${round} 0 ${round} ${round}V${bottom}Z` });
          delay(column, i, rows.length);
          root.append(column);
        });
        let d = "", pen = false;
        average.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? "L" : "M"}${mid(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
        if (d) root.append(svg("path", { class: "daily-avg", d, pathLength: 1 }));
      } else {
        const ends = [];
        for (const s of series) {
          let d = "", pen = false, end = null;
          rows.slice(0, full).forEach((r, i) => {
            if (r[s.key] === null) { pen = false; return; }
            const v = r[s.key] ?? 0;
            d += `${pen ? "L" : "M"}${mid(i).toFixed(1)} ${y(v).toFixed(1)}`;
            pen = true;
            end = { x: mid(i), y: y(v), name: s.name };
          });
          root.append(svg("path", { class: "daily-line", d, stroke: s.colour, pathLength: 1 }));
          if (end) ends.push(end);
        }
        // Names at the right end, nudged apart so they never overlap.
        ends.sort((a, b) => a.y - b.y);
        ends.forEach((e, k) => { e.at = Math.max(e.y, k ? ends[k - 1].at + 16 : M.top + 4); });
        // If that pushed the lowest names past the plot, lift the stack back up
        // so they don't run into the dates under the chart.
        for (let k = ends.length - 1; k >= 0; k--) ends[k].at = Math.min(ends[k].at, k === ends.length - 1 ? bottom - 8 : ends[k + 1].at - 16);
        for (const e of ends) root.append(label("daily-name", e.x + 10, e.at + 4, e.name, "start"));
      }
      // One hit area per day, as tall as the chart.
      rows.forEach((r, i) => {
        const g = svg("g", { class: "daily-day" });
        g.append(svg("line", { class: "daily-cross", x1: mid(i), x2: mid(i), y1: M.top, y2: bottom }));
        if (split && i < full) for (const s of series) if (r[s.key] !== null) g.append(svg("circle", { class: "daily-dot", cx: mid(i), cy: y(r[s.key] ?? 0), r: 4, fill: s.colour }));
        const hit = svg("rect", { x: M.left + i * slot, y: M.top, width: slot, height: bottom - M.top, fill: "transparent" });
        hint(hit, () => lines(r, i));
        g.append(hit);
        root.append(g);
      });
      const every = Math.ceil(rows.length / Math.max(3, Math.floor(width / 92)));
      rows.forEach((r, i) => { if ((rows.length - 1 - i) % every === 0) root.append(label("tick", mid(i), height - 6, partial && i === rows.length - 1 ? "Today" : dayName(r.day))); });
      return root;
    }));
  }
  draw();
  return box;
}

// ---------- Ranked bars ----------

// items: [{ name, sub, value, text, href, colour, tip }]
export function rankedBars(items, { most = Math.max(...items.map((i) => i.value)) } = {}) {
  const ul = el("ul", "ranked");
  for (const [i, item] of items.entries()) {
    const li = el("li");
    const row = el(item.href ? "a" : "div", "ranked-row");
    if (item.href) row.href = item.href;
    const name = el("span", "ranked-name", item.name);
    if (item.sub) name.append(el("small", "", item.sub));
    const track = el("span", "ranked-track");
    const fill = el("i");
    fill.style.width = `${Math.max(1.5, (100 * item.value) / most)}%`;
    delay(fill, i, items.length, 240);
    if (item.colour) fill.style.background = item.colour;
    track.append(fill);
    row.append(name, track, el("strong", "ranked-value", item.text ?? formatNumber(item.value)));
    if (item.tip) hint(row, () => item.tip);
    li.append(row);
    ul.append(li);
  }
  return ul;
}

// ---------- Rings: one small ring per row, filled to its value out of 100 ----------

// For anything with a top (a score, a percentage), in the spirit of the EX
// ring on Overview: the fuller the ring, the higher the number in it.
// items: [{ name, value (0–100), text, sub, poor, tip }]. poor paints the
// ring coral, as the Overview ring does for a score under 50.
export function rings(items) {
  const ul = el("ul", "rings");
  items.forEach((item, i) => {
    const li = el("li", "ring");
    li.tabIndex = 0;
    const v = Math.max(0, Math.min(100, item.value));
    const root = svg("svg", { viewBox: "0 0 100 100", "aria-hidden": "true" });
    root.append(svg("circle", { class: "ring-track", cx: 50, cy: 50, r: 42 }));
    if (v >= 0.5) {
      const arc = svg("circle", { class: `ring-fill${item.poor ? " is-poor" : ""}`, cx: 50, cy: 50, r: 42, pathLength: 100, "stroke-dasharray": `${v} 100`, transform: "rotate(-90 50 50)" });
      delay(arc, i, items.length, 360);
      root.append(arc);
    }
    const figure = el("div", "ring-figure");
    figure.append(root, el("strong", `ring-value${item.text.length > 3 ? " is-long" : ""}`, item.text));
    const name = el("span", "ring-name", item.name);
    if (item.sub) name.append(el("small", "", item.sub));
    li.append(figure, name);
    li.setAttribute("aria-label", `${item.name}: ${item.text}${item.sub ? `, ${item.sub}` : ""}`);
    if (item.tip) hint(li, () => item.tip);
    ul.append(li);
  });
  return ul;
}

// ---------- One ring split into shares, with a key beside it ----------

// For counts that add up to a whole, such as tasks by task. The biggest
// share is the darkest; past the sixth, the rest join "Everything else".
// items: [{ name, value, tip }], largest first. total: the whole, which can
// be more than the items add up to (hidden small groups count in "else").
const arcAt = (r, deg) => { const a = ((deg - 90) * Math.PI) / 180; return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`; };
const slice = (inner, outer, a, b) => {
  const big = b - a > 180 ? 1 : 0;
  return `M${arcAt(outer, a)}A${outer} ${outer} 0 ${big} 1 ${arcAt(outer, b)}L${arcAt(inner, b)}A${inner} ${inner} 0 ${big} 0 ${arcAt(inner, a)}Z`;
};
export function shareRing(items, { total, noun, format = formatNumber }) {
  const SHOWN = 6;
  const parts = items.slice(0, SHOWN).map((item, i) => ({ ...item, tone: `share-${i}` }));
  const rest = total - parts.reduce((n, p) => n + p.value, 0);
  if (rest > 0) parts.push({ name: "Everything else", value: rest, tone: "share-else", tip: ["Everything else", `${format(rest)} ${noun}, ${Math.round((100 * rest) / total)}%`] });
  const box = el("div", "share");
  const root = svg("svg", { viewBox: "-104 -104 208 208", role: "img", "aria-label": `${format(total)} ${noun}, split into ${parts.length} parts` });
  const key = el("ul", "share-key");
  const marks = [];
  const focus = (on) => { box.classList.toggle("is-focused", on !== null); marks.forEach((m, i) => m.forEach((n) => n.classList.toggle("is-on", i === on))); };
  let from = 0;
  parts.forEach((p, i) => {
    const size = (360 * p.value) / total;
    // A whole ring can't be drawn as one arc; stop just short of closing it.
    const path = svg("path", { class: `share-arc ${p.tone}`, d: slice(70, 100, from, from + Math.min(size, 359.99)) });
    from += size;
    delay(path, i, parts.length, 360);
    const share = Math.round((100 * p.value) / total);
    const li = el("li", "share-item");
    li.tabIndex = 0;
    li.append(el("i", p.tone), el("span", "share-name", p.name), el("strong", "", format(p.value)), el("span", "share-pct", `${share}%`));
    for (const node of [path, li]) {
      node.addEventListener("pointerenter", () => focus(i));
      node.addEventListener("pointerleave", () => focus(null));
      if (p.tip) hint(node, () => p.tip);
    }
    li.addEventListener("focus", () => focus(i));
    li.addEventListener("blur", () => focus(null));
    marks.push([path, li]);
    root.append(path);
    key.append(li);
  });
  const middle = svg("text", { class: "share-total", "text-anchor": "middle", y: 8 });
  middle.textContent = format(total);
  const caption = svg("text", { class: "share-noun", "text-anchor": "middle", y: 30 });
  caption.textContent = noun;
  root.append(middle, caption);
  const figure = el("div", "share-figure");
  figure.append(root);
  box.append(figure, key);
  return box;
}

// ---------- One bar split into parts ----------

const PARTS = ["#23289F", "#4A50C8", "#7A80DE", "#A5AAEC", "#C9CCF5", "#DFE1F7", "#ECEDFA"];
export function splitBar(values, nameOf) {
  const total = values.reduce((n, v) => n + v.people, 0);
  const box = el("div", "split-bar");
  const bar = el("div", "split-track");
  const list = el("ul", "split-key");
  values.forEach((v, i) => {
    const share = (100 * v.people) / total;
    const part = el("i");
    part.style.width = `${share}%`;
    part.style.background = PARTS[Math.min(i, PARTS.length - 1)];
    hint(part, () => [nameOf(v.value), `${formatNumber(v.people)} people, ${Math.round(share)}%`]);
    bar.append(part);
    const li = el("li");
    const dot = el("i");
    dot.style.background = PARTS[Math.min(i, PARTS.length - 1)];
    li.append(dot, el("span", "", nameOf(v.value)), el("strong", "", `${Math.round(share)}%`));
    list.append(li);
  });
  box.append(bar, list);
  return box;
}

// ---------- Sparkline ----------

// least: the smallest range to draw, so a wobble of a few points looks like one.
export function spark(values, { width = 132, height = 36, least = 0 } = {}) {
  const known = values.filter((v) => v !== null);
  const root = svg("svg", { class: "spark", viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true", preserveAspectRatio: "none" });
  if (known.length < 2) return root;
  const span = Math.max(Math.max(...known) - Math.min(...known), least) || 1;
  const low = (Math.max(...known) + Math.min(...known) - span) / 2;
  const x = (i) => 2 + (i / (values.length - 1)) * (width - 8);
  const y = (v) => 5 + (1 - (v - low) / span) * (height - 10);
  let d = "", pen = false;
  values.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
  root.append(svg("path", { class: "spark-line", d }));
  if (values.at(-1) !== null) {
    // A zero-length round line stays a true circle when the chart is stretched.
    const at = `M${x(values.length - 1).toFixed(1)} ${y(values.at(-1)).toFixed(1)}h0`;
    root.append(svg("path", { class: "spark-ring", d: at }), svg("path", { class: "spark-now", d: at }));
  }
  return root;
}

// ---------- Apps as a network, joined by the people they share ----------

// Drawn for the room it has: on a narrow card (a phone) the orbit is smaller
// and rounder, so the names and counts stay readable instead of shrinking.
export function network(data) {
  return responsive("network", (width) => drawNetwork(data, width < 560));
}
function drawNetwork({ apps, links }, narrow) {
  const W = narrow ? 440 : 760, H = narrow ? 460 : 500, RX = narrow ? 150 : 262, RY = narrow ? 168 : 178;
  // The busiest app sits at the centre; the rest orbit it.
  const order = [...apps].sort((a, b) => (b.people ?? 0) - (a.people ?? 0));
  const most = order[0]?.people ?? 1;
  const size = (n) => (narrow ? 20 : 24) + (narrow ? 40 : 52) * Math.sqrt((n ?? 0) / most);
  const places = new Map();
  order.forEach((a, i) => {
    const angle = -Math.PI / 4 + ((i - 1) / Math.max(1, order.length - 1)) * 2 * Math.PI;
    places.set(a.id, i === 0 ? { x: W / 2, y: H / 2 } : { x: W / 2 + RX * Math.cos(angle), y: H / 2 + RY * Math.sin(angle) });
  });
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": "Apps, sized by people and joined by the people who use both" });
  root.append(svg("ellipse", { class: "net-orbit", cx: W / 2, cy: H / 2, rx: RX, ry: RY }));
  const strongest = Math.max(1, ...links.map((l) => l.people ?? 0));
  const nameOf = (id) => apps.find((a) => a.id === id).name;
  const lines = svg("g"), marks = svg("g"), labels = svg("g");
  for (const l of [...links].sort((a, b) => (a.people ?? 0) - (b.people ?? 0))) {
    const a = places.get(l.from), b = places.get(l.to);
    const line = svg("line", { class: `net-link${l.people === null ? " is-hidden" : ""}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, "stroke-width": l.people === null ? 1.5 : 2 + 24 * (l.people / strongest) });
    hint(line, () => [`${nameOf(l.from)} and ${nameOf(l.to)}`, l.people === null ? "Fewer than 10 people" : `${formatNumber(l.people)} people use both`]);
    lines.append(line);
    if (l.people !== null && l.people / strongest > 0.12) {
      // On a line to the centre, halfway along the gap between the two circles,
      // so the count is never hidden under either one.
      const centre = places.get(order[0].id), length = Math.hypot(b.x - a.x, b.y - a.y);
      const ra = size(apps.find((x) => x.id === l.from).people), rb = size(apps.find((x) => x.id === l.to).people);
      const t = a === centre || b === centre ? (ra + (length - ra - rb) / 2) / length : 0.5;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const text = label("net-count", x, y + 4.5, formatNumber(l.people));
      const w = 14 + 8 * String(l.people).length;
      labels.append(svg("rect", { class: "net-tag", x: x - w / 2, y: y - 11, width: w, height: 22, rx: 11 }), text);
    }
  }
  for (const a of order) {
    const p = places.get(a.id), r = size(a.people);
    const dot = svg("circle", { class: "net-app", cx: p.x, cy: p.y, r, fill: appColour(a.id) });
    hint(dot, () => [a.name, a.people === null ? "Fewer than 10 people" : `${formatNumber(a.people)} people`]);
    // Names fit inside the large circles and sit outside the small ones.
    const inside = r > (narrow ? 40 : 50);
    marks.append(dot, label("net-people", p.x, p.y + (inside ? 2 : 6), a.people === null ? "–" : formatNumber(a.people)), label(`net-name${inside ? " is-inside" : ""}`, p.x, inside ? p.y + 21 : p.y + r + 20, a.name));
  }
  root.append(lines, labels, marks);
  return root;
}

// ---------- A number with its direction ----------

// note: one short line under the number that says what it is made of.
export function tile({ name, value, change, line, href, note }) {
  const box = el(href ? "a" : "div", "tile");
  if (href) box.href = href;
  box.append(el("span", "tile-name", name), el("strong", "tile-value", value));
  if (note) box.append(el("span", "tile-note", note));
  if (change) box.append(el("span", `tile-change${change.way > 0 ? " is-up" : change.way < 0 ? " is-down" : ""}`, change.text));
  if (line) box.append(line);
  return box;
}
export const card = (title, note, ...children) => {
  const box = el("section", "block");
  const head = el("div", "block-head");
  // A title is text, or text and nodes (such as a term with its "i").
  const h = el("h2");
  h.append(...[].concat(title));
  head.append(h);
  if (note) head.append(typeof note === "string" ? el("span", "block-note", note) : note);
  box.append(head, ...children);
  return box;
};
export { hideTip, showTip };
