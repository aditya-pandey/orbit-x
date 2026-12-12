// Improvements (the Friction tool): what would raise the score most, and
// whether the changes already made are working.

import { el, fetchJson, formatNumber } from "/app/console.js";
import { frictionWords, gainOf, hint, measureText, targetText, trend } from "/app/ex.js";
import { ask, blank, drawFilters, tooSmall, useLabels, withFilters } from "/app/filters.js";
import { card, DIMENSIONS } from "/app/charts.js";
import { dataTable } from "/app/table.js";
import { why } from "/app/why.js";

const $ = (id) => document.getElementById(id);
const SHORT = 11;
const asked = new URLSearchParams(location.search);
let at = asked.get("task") ? { task: asked.get("task"), dimension: asked.get("measure") } : null;
const dated = (iso) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

// ---------- Changes being tracked ----------

const RESULTS = { better: ["Improved", "good"], worse: ["Got worse", "poor"], same: ["No real change", "none"] };
function result(f) {
  if (f.result === "collecting") {
    const box = el("div", "collecting");
    const bar = el("i");
    const fill = el("b");
    fill.style.width = `${Math.min(100, (100 * f.collected) / f.needs)}%`;
    bar.append(fill);
    box.append(el("span", "", `Collecting data: ${formatNumber(f.collected)} of ${f.needs}`), bar);
    hint(box, () => ["Collecting data", `A result needs ${f.needs} readings after the start date`]);
    return box;
  }
  const [text, key] = RESULTS[f.result];
  const tag = el("span", `state state-${key}`, text);
  hint(tag, () => [text, f.result === "same" ? "Any difference is within normal variation" : "More than normal variation. Other changes may also have helped"]);
  return tag;
}

function tracked(fixes, changed) {
  return dataTable({
    caption: "Changes being tracked",
    rows: fixes.map((f) => {
      const row = { ...f };
      const tr = el("tr", "detail-row");
      tr.hidden = true;
      const td = el("td");
      td.colSpan = 7;
      tr.append(td);
      row.below = tr;
      row.toggle = (button) => {
        tr.hidden = !tr.hidden;
        button.setAttribute("aria-expanded", String(!tr.hidden));
        if (tr.hidden || td.childElementCount) return;
        const foot = el("div", "detail-foot");
        foot.append(el("p", "", f.how === "nudge" ? "Change made: a nudge in the app." : `Change made: a process change in ${f.system}.`));
        if (!f.endedAt) {
          const end = el("button", "secondary sm", "Stop tracking");
          end.type = "button";
          end.addEventListener("click", async () => { end.disabled = true; await fetch(`/api/ex/fixes/${f.id}/end`, { method: "POST" }); changed(); });
          foot.append(end);
        }
        td.append(el("h3", "", `${f.name}: ${DIMENSIONS[f.dimension].toLowerCase()} over 16 weeks`), trend(f.weeks, { name: DIMENSIONS[f.dimension], height: 220, start: f.startedAt, format: (v) => measureText(f.dimension, v, { withUnit: false }) }), foot);
      };
      return row;
    }),
    columns: [
      { key: "measure", name: "Measure", sort: (f) => DIMENSIONS[f.dimension], cell: (f) => { const s = el("span", "", DIMENSIONS[f.dimension]); s.append(el("small", "", f.name)); return s; } },
      { key: "how", name: "Change made", extra: true, sort: (f) => f.startedAt, cell: (f) => { const s = el("span", "", f.how === "nudge" ? "Nudge" : "Process change"); s.append(el("small", "", `Since ${dated(f.startedAt)}`)); return s; } },
      { key: "before", name: "Before", num: true, about: "The 28 days before it started", cell: (f) => measureText(f.dimension, f.before.dims[f.dimension].value) },
      { key: "after", name: "After", num: true, about: "The latest 28 days since it started", cell: (f) => (f.early ? null : el("strong", "", measureText(f.dimension, f.after.dims[f.dimension].value))) },
      { key: "target", name: "Target", num: true, extra: true, cell: (f) => targetText(f.dimension, f.targets) },
      { key: "result", name: "Result", sort: (f) => f.result, cell: result },
      { key: "open", name: "", cell: (f) => {
        const b = el("button", "ghost sm", "Chart");
        b.type = "button";
        b.setAttribute("aria-expanded", "false");
        b.setAttribute("aria-label", `Chart for ${f.name}, ${DIMENSIONS[f.dimension].toLowerCase()}`);
        b.addEventListener("click", () => f.toggle(b));
        return b;
      } },
    ],
  });
}

// ---------- The page ----------

withFilters(async (filters, go, current) => {
  const [report, { fixes }] = await Promise.all([ask("friction", filters), fetchJson("/api/ex/fixes").catch(() => ({ fixes: [] }))]);
  if (!current()) return;
  useLabels(report.method);
  drawFilters($("filters"), filters, report.choices, go);
  const content = $("content");
  if (report.hidden) return tooSmall(content, report, filters);
  const again = () => go(filters);
  const running = fixes.filter((f) => !f.endedAt), done = fixes.filter((f) => f.endedAt);
  const todo = report.friction.filter((f) => !running.some((o) => o.task === f.task && o.dimension === f.dimension));
  const parts = [];
  if (todo.length) {
    const first = todo.find((f) => f.task === at?.task && f.dimension === at?.dimension) ?? todo.find((f) => f.task === at?.task) ?? todo[0];
    const panel = el("aside", "block w4");
    panel.setAttribute("aria-label", "About the selected opportunity");
    const list = el("div");
    let all = todo.indexOf(first) >= SHORT;
    const pick = (f, scroll) => {
      at = { task: f.task, journeyId: f.journeyId, dimension: f.dimension };
      for (const b of list.querySelectorAll("[data-key]")) {
        const on = b.dataset.key === `${f.task}|${f.dimension}`;
        b.setAttribute("aria-pressed", String(on));
        b.closest("tr").classList.toggle("is-picked", on);
      }
      why(panel, at, filters, { changed: again });
      if (scroll && panel.getBoundingClientRect().top > innerHeight - 200) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const draw = () => {
      list.replaceChildren(dataTable({
        caption: "Opportunities, largest EX Index gain first", rows: all ? todo : todo.slice(0, SHORT), sortBy: "gain", descending: true,
        columns: [
          { key: "what", name: "Opportunity", sort: (f) => frictionWords(f).title, cell: (f) => {
            const b = el("button", "pick", frictionWords(f).title);
            b.type = "button";
            b.dataset.key = `${f.task}|${f.dimension}`;
            b.append(el("small", "", f.transaction));
            b.addEventListener("click", () => pick(f, true));
            return b;
          } },
          { key: "now", name: "Current", num: true, cell: (f) => frictionWords(f).now },
          { key: "target", name: "Target", num: true, extra: true, cell: (f) => frictionWords(f).target },
          { key: "affected", name: "Tasks affected", num: true, extra: true, high: true, sort: (f) => f.affected, cell: (f) => formatNumber(f.affected) },
          { key: "gain", name: "EX Index gain", num: true, high: true, about: "How many points the EX Index would rise if this measure reached its target", sort: gainOf, cell: (f) => el("strong", "", `+${gainOf(f).toFixed(1)} pts`) },
        ],
      }));
      if (!all && todo.length > SHORT) {
        const more = el("button", "ghost sm show-all", `Show all ${todo.length}`);
        more.type = "button";
        more.addEventListener("click", () => { all = true; draw(); pick(todo.find((f) => f.task === at.task && f.dimension === at.dimension)); });
        list.append(more);
      }
    };
    draw();
    const box = card("Opportunities", "Pick one to see the cause", list);
    box.classList.add("w8");
    // Their own row of the grid, so the panel stays beside the list as you
    // scroll and never slides over the tables below.
    const pair = el("div", "board");
    pair.append(box, panel);
    parts.push(pair);
    pick(first);
  }
  if (running.length) parts.push(card("Changes being tracked", "Everyone, 28 days before against the latest 28 days", tracked(running, again)));
  if (done.length) parts.push(card("Finished", null, tracked(done, again)));
  if (!parts.length) return blank(content, "Nothing to improve right now", report.runs ? "Every scored task is close to its target." : "No tasks were recorded in this period.");
  content.className = "board";
  content.replaceChildren(...parts);
}, ["task", "measure"]);
