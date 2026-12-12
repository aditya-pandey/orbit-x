// The design system page (/app/design). Nothing here is a copy: colours and
// sizes are read from orbit.css as the browser draws it, and the charts and
// cards are drawn by the same functions the other pages use. Change a token
// in orbit.css and this page changes with it.
import { el, emptyState, icon, pill } from "/app/console.js";
import { appColour, card, DIMENSIONS, legend, paintScore, rankedBars, rings, scoreGrid, shareRing, scoreKey, spark, splitBar, tile } from "/app/charts.js";
import { PLACES } from "/app/shell.js";
import { moreMenu } from "/app/controls.js";

const $ = (id) => document.getElementById(id);
const root = getComputedStyle(document.documentElement);
const token = (name) => root.getPropertyValue(name).trim();

// ---------- Colour ----------

// A colour as the browser resolves it, in hex, and its contrast with the card
// surface it sits on: white in light mode, #14172C in dark mode.
const probe = el("i");
probe.hidden = true;
document.body.append(probe);
function resolve(value) {
  probe.style.color = "";
  probe.style.color = value;
  const [r, g, b] = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g).map(Number);
  return { hex: `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("").toUpperCase()}`, rgb: [r, g, b] };
}
const lum = ([r, g, b]) => {
  const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (rgb) => {
  const [a, b] = [lum(rgb), lum(resolve("var(--surface)").rgb)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
};

const GROUPS = [
  ["Brand", "The product's own colours", [
    ["--night", "Night", "The deepest indigo: the rail's start, primary hover"],
    ["--indigo", "Indigo", "The product: primary buttons, links, focus"],
    ["#F7A21B", "Marigold", "Only the person's dot in the logo and tool marks"],
    ["--now", "Now", "Only the 'today' marker on a chart"],
  ]],
  ["Surfaces and lines", "What everything sits on", [
    ["--bg", "Page", "Behind the cards"],
    ["--surface", "Card", "Cards, menus, fields"],
    ["--surface-2", "Raised", "Table heads, code"],
    ["--surface-hover", "Hover", "A row or item under the pointer"],
    ["--border-subtle", "Line, light", "Between rows"],
    ["--border", "Line", "Around cards"],
    ["--border-strong", "Line, strong", "Around fields and secondary buttons"],
  ]],
  ["Text", "Two inks do almost everything", [
    ["--ink", "Ink", "Titles, numbers, body"],
    ["--text-2", "Ink, soft", "Long text inside cards"],
    ["--muted", "Muted", "Labels, notes, axis text"],
    ["--muted-2", "Muted, light", "Placeholders only"],
  ]],
  ["Status", "Only ever means good, watch, poor or none, and always with a word", [
    ["--green", "Good", "Better, measured, healthy, on target"],
    ["--amber", "Watch", "Mixed, waiting, provisional, off target"],
    ["--red", "Poor", "Worse, refused, failing, far off target"],
    ["--grey", "None", "Not measured, off"],
    ["--green-soft", "Good, soft", "Behind a good pill"],
    ["--amber-soft", "Watch, soft", "Behind a watch pill"],
    ["--red-soft", "Poor, soft", "Behind a poor pill"],
  ]],
  ["Data", "One hue carries amount; apps keep the same colour everywhere", [
    ["--mark", "Mark", "Bars, lines, the dial"],
    ["--mark-soft", "Mark, soft", "The second series, hover tracks"],
    ["--mark-faint", "Mark, faint", "Tracks and empty space in a chart"],
    [appColour("web"), "Web app", "Always this colour for web"],
    [appColour("mobile"), "Phone app", "Always this colour for the phone"],
    [appColour("kiosk"), "Kiosk", "Always this colour for kiosks"],
    [appColour("neev"), "Neev", "Always this colour for Neev"],
  ]],
  ["Workspace", "The pill beside the workspace name", [
    ["--green", "Live", "Real people's data"],
    ["#6D3FC0", "Demo · synthetic", "Synthetic data for showing the console"],
    ["#0E7C8C", "Development", "For building and testing"],
  ]],
];

function colours() {
  const box = $("ds-colours");
  box.replaceChildren();
  for (const [name, about, list] of GROUPS) {
    const block = card(name, about);
    block.classList.add("ds-gap");
    const grid = el("div", "ds-swatches");
    for (const [value, label, use] of list) {
      const { hex, rgb } = resolve(value.startsWith("--") ? `var(${value})` : value);
      const item = el("div", "ds-swatch");
      const chip = el("span", "ds-chip");
      chip.style.background = hex;
      const ratio = contrast(rgb);
      const words = el("div", "ds-swatch-words");
      words.append(el("strong", "", label), el("span", "mono", value.startsWith("--") ? `${value} · ${hex}` : hex), el("span", "", use));
      const badge = el("span", `ds-ratio${ratio >= 4.5 ? " is-text" : ""}`, `${ratio.toFixed(1)}:1`);
      badge.title = ratio >= 4.5 ? "Fine for text on this surface" : ratio >= 3 ? "Large text and marks only" : "Fills and lines only";
      item.append(chip, words, badge);
      grid.append(item);
    }
    block.append(grid);
    box.append(block);
  }
  $("ds-ramp").append(scoreKey());
  const steps = el("div", "ds-ramp-steps");
  for (const score of [20, 40, 50, 62, 75, 90]) {
    const cell = el("span", "cell");
    cell.textContent = String(score);
    paintScore(cell, score); // the same paint the scorecard uses
    steps.append(cell);
  }
  $("ds-ramp").append(steps);
}

// ---------- Type ----------

const TYPE = [
  ["Page title", () => { const h = el("div", "page-header"); h.append(el("h1", "", "Usage")); return [h, h.firstChild]; }],
  ["Big number", () => { const n = el("span", "tile-value", "5,728"); return [n, n]; }],
  ["Dial number", () => { const n = el("span", "ds-dial-sample", "73"); return [n, n]; }],
  ["Card title", () => { const h = el("div", "block-head"); h.append(el("h2", "", "Tasks a day")); return [h, h.firstChild]; }],
  ["Body", () => { const p = el("p", "ds-body-sample", "Plain sentences that say what a number means and what to do next."); return [p, p]; }],
  ["Label", () => { const n = el("span", "tile-name", "Success rate"); return [n, n]; }],
  ["Note", () => { const n = el("span", "block-note", "Last 28 days"); return [n, n]; }],
  ["Code and keys", () => { const n = el("code", "ds-code-sample", "orbit.track(\"apply_leave\")"); return [n, n]; }],
];

function type() {
  const box = $("ds-type");
  for (const [name, make] of TYPE) {
    const row = el("div", "ds-type-row");
    const [sample, measured] = make();
    const spec = el("div", "ds-type-spec");
    spec.append(el("strong", "", name));
    const out = el("span", "mono", "");
    spec.append(out);
    const cell = el("div", "ds-type-sample");
    cell.append(sample);
    row.append(spec, cell);
    box.append(row);
    requestAnimationFrame(() => {
      const s = getComputedStyle(measured);
      const family = s.fontFamily.split(",")[0].replaceAll('"', "");
      const line = s.lineHeight === "normal" ? "normal" : `${Math.round(parseFloat(s.lineHeight))}px`;
      out.textContent = `${family} ${s.fontWeight} · ${parseFloat(s.fontSize)}px / ${line}`;
    });
  }
}

// ---------- Space, corners, depth ----------

function shape() {
  const space = $("ds-space");
  for (const [px, use] of [[4, "Inside chips, between a label and its value"], [8, "Between buttons, between filters"], [12, "Inside fields"], [14, "Under a card title"], [18, "Between cards on the board"], [20, "Inside a card"], [24, "Between sections of a form"], [56, "The page margin on a wide screen"]]) {
    const row = el("div", "ds-space-row");
    const bar = el("i");
    bar.style.width = `${px}px`;
    row.append(el("span", "mono", `${px}px`), bar, el("span", "", use));
    space.append(row);
  }
  const radius = $("ds-radius");
  for (const [value, name, use] of [["var(--radius-sm)", "Small", "Tags, cells"], ["10px", "Field", "Inputs and dropdowns"], ["var(--radius)", "Medium", "Segmented controls, menus"], ["20px", "Card", "Cards and tiles"], ["99px", "Round", "Buttons, pills, chips"], ["var(--radius-sheet)", "Sheet", "Sheets on a phone"]]) {
    const item = el("div", "ds-radius-item");
    const box = el("span", "ds-radius-box");
    box.style.borderRadius = value;
    item.append(box, el("strong", "", name), el("span", "", `${use} · ${value.startsWith("var") ? token(value.slice(4, -1)) : value}`));
    radius.append(item);
  }
  for (const [shadow, name, use] of [["var(--shadow-sm)", "Resting", "Almost flat: cards rest on a line, not a shadow"], ["var(--shadow-lg)", "Lifted", "Menus, the calendar, search, tooltips"]]) {
    const item = el("div", "ds-radius-item");
    const box = el("span", "ds-radius-box is-shadow");
    box.style.boxShadow = shadow;
    item.append(box, el("strong", "", name), el("span", "", use));
    radius.append(item);
  }
}

// ---------- Motion ----------

function motion() {
  const box = $("ds-motion");
  const rows = [
    ["--fast", "Hover, press, colour changes"],
    ["--base", "Things that move: menus, tabs, a card lifting"],
    ["--ease", "Standard: starts quick, settles softly"],
    ["--ease-out", "Arriving: for things that rise or grow in"],
  ];
  const list = el("dl", "ds-spec");
  for (const [name, use] of rows) list.append(el("dt", "mono", name), el("dd", "", `${token(name)} · ${use}`));
  box.append(list);
  $("ds-play").addEventListener("click", () => {
    for (const ball of [$("ds-ball-ease"), $("ds-ball-out")]) {
      ball.classList.remove("is-moved");
      void ball.offsetWidth;
      ball.classList.add("is-moved");
    }
  });
}

// ---------- Marks and icons ----------

function marks() {
  const box = $("ds-marks");
  for (const place of PLACES) {
    for (const view of place.views.filter((v) => v.mark)) {
      const item = el("a", "ds-mark");
      item.href = view.path;
      const img = el("img");
      img.src = `/app/brand/tool-${view.mark}.svg`;
      img.alt = "";
      const tileImg = el("img");
      tileImg.src = `/app/brand/tool-${view.mark}-tile.svg`;
      tileImg.alt = "";
      item.append(img, tileImg, el("strong", "", view.name), el("span", "", place.name));
      box.append(item);
    }
  }
  const icons = $("ds-icons");
  icons.append(el("div", "block-head"));
  icons.firstChild.append(el("h2", "", "Line icons"), el("span", "block-note", "24px grid, 2px line, round ends"));
  const grid = el("div", "ds-icon-grid");
  for (const name of ["search", "bell", "help", "gear", "calendar", "plus", "edit", "copy", "check", "x", "trash", "download", "upload", "send", "external", "refresh", "eye", "clock", "alert", "shield", "flag", "trendUp", "trendDown", "users", "layers", "chart", "journey", "branch", "zap", "book", "keyboard", "mail", "play", "stop"]) {
    const item = el("span", "ds-icon");
    item.append(icon(name), el("span", "mono", name));
    grid.append(item);
  }
  icons.append(grid);
}

// ---------- Numbers ----------

const wide = (node, w) => { node.classList.add(w); return node; };

function numbers() {
  const box = $("ds-numbers");
  const days = [61, 63, 64, 62, 66, 65, 68, 67, 70, 69, 72, 73];
  box.append(
    wide(tile({ name: "Tasks", value: "5,728", note: "205 a day" }), "w3"),
    wide(tile({ name: "Success rate", value: "87%", change: { way: 1, text: "+2.1 pts, clear" }, note: "4,995 of 5,728 tasks" }), "w3"),
    wide(tile({ name: "Error rate", value: "3.4%", change: { way: -1, text: "+0.9 pts, clear" }, note: "Apps that report errors" }), "w3"),
    wide(tile({ name: "EX Index", value: "73", change: { way: 0, text: "−1.1, normal" }, line: spark(days) }), "w3"),
  );
  const states = el("div", "ds-row");
  states.append(...[["good", "Better"], ["mixed", "Watch"], ["poor", "Worse"], ["none", "Not measured"]].map(([k, t]) => el("span", `state state-${k}`, t)));
  const pills = el("div", "ds-row");
  pills.append(pill("Measured", "green"), pill("Provisional", "amber"), pill("Refused", "red"), pill("Web", "blue"), el("span", "pill", "Draft"));
  const chips = el("div", "ds-row");
  for (const t of ["Location: Manesar", "Shift: Night"]) {
    const chip = el("span", "chip", t);
    const x = el("button", "chip-x");
    x.type = "button";
    x.setAttribute("aria-label", `Remove ${t}`);
    x.append(icon("x"));
    chip.append(x);
    chips.append(chip);
  }
  const labels = card("Labels", "Each kind has one job");
  labels.append(el("p", "ds-label-name", "State words: status, with a shape"), states, el("p", "ds-label-name", "Pills: a category or a stage"), pills, el("p", "ds-label-name", "Chips: something chosen, that can be removed"), chips);
  box.append(wide(labels, "w6"));

  const cols = Object.values(DIMENSIONS).slice(0, 4);
  const grid = card("Score grid", "Hover a cell");
  grid.append(scoreGrid({
    corner: "Task", columns: cols,
    rows: [
      { key: "a", name: "View payslip", sub: "Pay and finances", total: 81, cells: [88, 92, 74, null] },
      { key: "b", name: "Apply leave", sub: "Attendance and leave", total: 64, cells: [58, 71, 44, 80] },
    ],
  }));
  box.append(wide(grid, "w6"));

  const ranked = card("Ranked bars", "Biggest first");
  ranked.append(rankedBars([
    { name: "Apply leave", sub: "Attendance and leave", value: 1840 },
    { name: "View payslip", sub: "Pay and finances", value: 1320 },
    { name: "Book a room", sub: "Meetings", value: 640 },
    { name: "Claim travel", sub: "Travel and expense", value: 210 },
  ]));
  box.append(wide(ranked, "w6"));

  const split = card("Parts of a whole", "One bar, named below");
  split.append(splitBar([{ value: "web", people: 620 }, { value: "mobile", people: 480 }, { value: "kiosk", people: 140 }], (v) => ({ web: "Web", mobile: "Phone", kiosk: "Kiosk" })[v]));
  box.append(wide(split, "w6"));

  const ringRow = card("Rings", "For a score or a percentage");
  ringRow.append(rings([
    { name: "View payslip", value: 84, text: "84" },
    { name: "Apply leave", value: 71, text: "71" },
    { name: "Claim travel", value: 42, text: "42", poor: true },
  ]), el("p", "quiet-note", "Full means 100. A score under 50 turns coral, as on the Overview ring. Times and steps have no top, so they stay bars."));
  box.append(wide(ringRow, "w6"));

  const shares = card("Shares of one ring", "For counts that add up");
  shares.append(shareRing([
    { name: "Apply leave", value: 1840 }, { name: "View payslip", value: 1320 }, { name: "Book a room", value: 640 },
  ], { total: 4010, noun: "tasks" }));
  box.append(wide(shares, "w6"));

  const key = card("Legends", "For two series or more");
  key.append(legend([{ name: "Web", colour: appColour("web") }, { name: "Phone", colour: appColour("mobile") }, { name: "Kiosk", colour: appColour("kiosk") }]),
    el("p", "quiet-note", "One series needs no legend. Up to four are also named on the chart itself."));
  box.append(wide(key, "w6"));

  const rules = card("Chart rules", null);
  const list = el("ul", "ds-list");
  for (const t of ["One axis. Two measures of different size get two charts.", "Bars start at zero; the grid stays faint.", "A colour follows the thing, not its rank: Web is the same blue on every page.", "Numbers on hover, and a table for anyone who wants every value.", "Today is drawn lighter: it is still filling up."]) list.append(el("li", "", t));
  rules.append(list);
  box.append(wide(rules, "w6"));
}

// ---------- Containers ----------

function containers() {
  const box = $("ds-containers");
  const simple = card("A card", "A note on the right");
  simple.append(el("p", "ds-body-sample", "One idea per card. The title is a noun; the note says the period, the source or how to read it."), el("p", "quiet-note", "A quiet note sits under the content when it needs one."));
  box.append(wide(simple, "w4"));

  const tableCard = el("section", "card");
  const head = el("div", "card-head");
  const words = el("div");
  words.append(el("h2", "", "A table"), el("p", "", "Labels left, numbers right, all in the same width digits."));
  head.append(words);
  const wrap = el("div", "table-wrap");
  const table = el("table", "data");
  const thead = el("thead");
  const tr = el("tr");
  tr.append(el("th", "", "Task"), el("th", "num", "Volume"), el("th", "num", "Success rate"), el("th", "", "State"));
  thead.append(tr);
  const tbody = el("tbody");
  for (const [task, n, rate, state, word] of [["Apply leave", "1,840", "91%", "good", "Better"], ["View payslip", "1,320", "84%", "none", "Normal"], ["Claim travel", "210", "62%", "poor", "Worse"]]) {
    const row = el("tr");
    const s = el("td");
    s.append(el("span", `state state-${state}`, word));
    row.append(el("td", "", task), el("td", "num", n), el("td", "num", rate), s);
    tbody.append(row);
  }
  table.append(thead, tbody);
  wrap.append(table);
  tableCard.append(head, wrap);
  box.append(wide(tableCard, "w8"));

  const empty = card("Empty state", "The only kind; blank() shows it at page size");
  empty.append(emptyState("users", "No audiences yet", "An audience is a group of people chosen by role, place or shift. Make one to compare it or send it a message.", { label: "Make an audience", onClick: () => {} }));
  box.append(wide(empty, "w6"));

  const alerts = card("Alerts", "In the bell, newest first");
  const list = el("div", "alert-list ds-alerts");
  for (const [tone, title, text, mark] of [["poor", "Pay and finances fell 5.2", "Clearly more than normal variation, last 28 days", "trendDown"], ["good", "Fix result: Apply leave", "Steps fell from 7.1 to 4.3 after the change", "trendUp"], ["warn", "Kiosk app is silent", "No signals for 2 days", "clock"]]) {
    const a = el("a", `alert-item tone-${tone}`);
    a.href = "#containers";
    const m = el("span", "alert-mark");
    m.append(icon(mark));
    const w = el("span", "alert-words");
    w.append(el("span", "alert-title", title), el("span", "alert-text", text));
    a.append(m, w);
    list.append(a);
  }
  alerts.append(list);
  box.append(wide(alerts, "w6"));
}

// ---------- The page ----------

function tabsSample() {
  const row = el("nav", "view-tabs ds-view-tabs");
  row.setAttribute("aria-label", "Example view tabs");
  const place = PLACES.find((p) => p.id === "actions");
  for (const [i, v] of place.views.entries()) {
    const a = el("a", "view-link");
    a.href = v.path;
    const img = el("img", "mark");
    img.src = `/app/brand/tool-${v.mark}.svg`;
    img.alt = "";
    a.append(img, el("span", "", v.name));
    if (i === 0) a.setAttribute("aria-current", "page");
    row.append(a);
  }
  $("ds-tabs").append(el("p", "ds-label-name", "View tabs, as on Actions"), row);
}

// Light up the section in view in the index on the left.
function follow() {
  const links = [...document.querySelectorAll(".ds-index a")];
  const watch = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const a of links) a.toggleAttribute("aria-current", a.hash === `#${entry.target.id}`);
    }
  }, { rootMargin: "-20% 0px -70% 0px" });
  for (const section of document.querySelectorAll(".ds-section")) watch.observe(section);
}

$("ds-icon-button").append(icon("help"));
$("ds-more").replaceWith(moreMenu("More actions", [{ label: "New key", danger: true, onClick: ({ close }) => close() }, { label: "Switch off", onClick: ({ close }) => close() }]));
const search = $("ds-search-wrap");
search.prepend(icon("search"));
for (const b of $("ds-segmented").children) b.addEventListener("click", () => { for (const o of $("ds-segmented").children) o.setAttribute("aria-pressed", String(o === b)); });
$("ds-date").value = new Date().toLocaleDateString("en-CA");

colours();
document.addEventListener("ox-theme", colours);
type();
shape();
motion();
marks();
tabsSample();
numbers();
containers();
follow();
