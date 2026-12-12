// One table for every page: click a heading to sort, values in their own
// units, and a mark beside anything far from its target.

import { el, icon } from "/app/console.js";
import { hint } from "/app/ex.js";

// columns: [{ key, name, about, num, extra, sort(row) -> value, cell(row) -> node or text }]
// extra: a column that small screens leave out.
// sort is optional: without it the column can't be sorted. high: true puts
// large values first on the first click.
const classOf = (c) => `${c.num ? "num" : ""}${c.extra ? " extra" : ""}`.trim();
export function dataTable({ caption, columns, rows, sortBy = null, descending = false }) {
  const table = el("table", "data");
  table.append(el("caption", "visually-hidden", caption));
  const head = el("tr"), body = el("tbody");
  let by = sortBy, down = descending;
  const draw = () => {
    const column = columns.find((c) => c.key === by);
    const list = column?.sort ? [...rows].sort((a, b) => {
      const x = column.sort(a), y = column.sort(b);
      // Anything not measured stays at the end, whichever way it is sorted.
      if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
      if (y === null || y === undefined) return -1;
      return (down ? -1 : 1) * (typeof x === "string" ? x.localeCompare(y) : x - y);
    }) : rows;
    body.replaceChildren(...list.flatMap((row) => {
      const tr = el("tr", row.className ?? "");
      columns.forEach((c, i) => {
        const td = el(i === 0 ? "th" : "td", classOf(c));
        if (i === 0) td.scope = "row";
        const value = c.cell(row);
        td.append(value === null || value === undefined ? Object.assign(el("span", "none", "–"), { title: "Not enough data" }) : value);
        tr.append(td);
      });
      return row.below ? [tr, row.below] : [tr];
    }));
    [...head.children].forEach((th, i) => {
      if (columns[i].sort) th.setAttribute("aria-sort", columns[i].key === by ? (down ? "descending" : "ascending") : "none");
    });
  };
  for (const c of columns) {
    const th = el("th", classOf(c));
    th.scope = "col";
    if (c.sort) {
      const b = el("button", "sort", c.name);
      b.type = "button";
      b.append(icon("chevronDown"));
      if (c.about) hint(b, () => [c.name, c.about]);
      b.addEventListener("click", () => {
        if (by === c.key) down = !down; else { by = c.key; down = Boolean(c.high); }
        draw();
      });
      th.append(b);
    } else {
      th.append(c.name);
      if (c.about) hint(th, () => [c.name, c.about]);
    }
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);
  table.append(thead, body);
  draw();
  const wrap = el("div", "data-wrap");
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", caption);
  wrap.append(table);
  return wrap;
}

// A value, marked when its score is under 50: far closer to the worst value
// than to the target. The mark is a shape and a word, not only a colour.
export function valueCell(text, { poor = false, tip } = {}) {
  if (text === null || text === undefined) return null;
  const span = el("span", poor ? "below" : "", text);
  if (poor) span.append(el("span", "visually-hidden", ", well below target"));
  if (tip) hint(span, () => tip);
  return span;
}
export function belowKey() {
  const key = el("span", "below-key");
  key.append(el("span", "below", ""), "Well below target");
  return key;
}
// A score out of 100 with a short bar, the same on every page.
export function scoreCell(score) {
  if (score === null || score === undefined) return null;
  const box = el("span", "score-cell");
  const bar = el("i");
  const fill = el("b", score < 50 ? "is-poor" : "");
  fill.style.width = `${score}%`;
  bar.append(fill);
  box.append(el("strong", "", String(Math.round(score))), bar);
  return box;
}
