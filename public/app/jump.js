// Search in the top bar: type a few letters to jump to any page, journey or
// task (like the search in Adobe Experience Platform's top bar). Opens with
// the button, Cmd+K or Ctrl+K, or "/".

import { el, fetchJson, icon } from "/app/console.js";
import { linkTo, readFilters } from "/app/filters.js";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const PER_GROUP = 6;

// pages: () => [{ name, group, href }], read when the dialog opens, so a page
// that only some people may see is listed only for them.
export function jumpButton(pages, recent = () => []) {
  const button = el("button", "jump-button");
  button.type = "button";
  button.setAttribute("aria-label", "Search pages, journeys and tasks");
  button.append(icon("search"), el("span", "jump-button-text", "Search"), el("kbd", "", MAC ? "⌘K" : "Ctrl K"));

  const dialog = el("dialog", "jump");
  dialog.setAttribute("aria-label", "Search");
  const field = el("label", "jump-field");
  const input = el("input");
  input.type = "search";
  input.placeholder = "Search pages, journeys and tasks";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "jump-list");
  field.append(icon("search"), input, el("kbd", "", "Esc"));
  const list = el("div", "jump-list");
  list.id = "jump-list";
  list.setAttribute("role", "listbox");
  const foot = el("p", "jump-foot");
  foot.append(el("kbd", "", "↑"), el("kbd", "", "↓"), " to move", el("kbd", "", "Enter"), " to open");
  dialog.append(field, list, foot);
  document.body.append(dialog);

  // Journeys and tasks come from the Usage report, fetched once.
  let more = null;
  const loadMore = () => (more ??= fetchJson("/api/ex/pulse?days=28").then((report) => {
    const filters = readFilters();
    const journeys = new Map();
    const tasks = [];
    for (const t of report.tasks ?? []) {
      journeys.set(t.journeyId, { name: t.journey, group: "Journeys", note: "Scorecard", href: linkTo("/app/journeys", filters, { id: t.journeyId }) });
      tasks.push({ name: t.name, group: "Tasks", note: t.journey, href: linkTo("/app/journeys", filters, { id: t.journeyId, task: t.task }) });
    }
    return [...journeys.values(), ...tasks];
  }).catch(() => []));

  let items = [], active = 0, extra = [];
  const setActive = (i) => {
    const rows = list.querySelectorAll("[role=option]");
    if (!rows.length) return input.removeAttribute("aria-activedescendant");
    active = (i + rows.length) % rows.length;
    rows.forEach((row, n) => row.setAttribute("aria-selected", String(n === active)));
    input.setAttribute("aria-activedescendant", rows[active].id);
    rows[active].scrollIntoView({ block: "nearest" });
  };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const all = [...pages(), ...extra];
    const found = q ? all.filter((item) => `${item.name} ${item.note ?? ""}`.toLowerCase().includes(q)) : [...recent(), ...all.filter((item) => item.group === "Pages")];
    // Names that start with what was typed come first.
    if (q) found.sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)));
    list.replaceChildren();
    items = [];
    for (const group of ["Recent", "Pages", "Journeys", "Tasks"]) {
      const rows = found.filter((item) => item.group === group).slice(0, q ? PER_GROUP : 99);
      if (!rows.length) continue;
      list.append(el("div", "jump-group", group));
      for (const item of rows) {
        const a = el("a", "jump-item");
        a.href = item.href;
        a.id = `jump-${items.length}`;
        a.setAttribute("role", "option");
        a.tabIndex = -1;
        a.append(el("span", "jump-name", item.name));
        if (item.note) a.append(el("span", "jump-note", item.note));
        a.addEventListener("pointermove", () => { if (items[active] !== item) setActive(items.indexOf(item)); });
        list.append(a);
        items.push(item);
      }
    }
    if (!items.length) list.append(el("p", "jump-none", `Nothing matches “${input.value.trim()}”. Try a page, a journey or a task name.`));
    setActive(0);
  };

  const open = () => {
    if (dialog.open) return;
    input.value = "";
    draw();
    dialog.showModal();
    input.focus();
    loadMore().then((rows) => { extra = rows; if (dialog.open && input.value.trim()) draw(); });
  };
  button.addEventListener("click", open);
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive(active + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive(active - 1); }
    else if (event.key === "Enter" && items[active]) { event.preventDefault(); location.assign(items[active].href); }
  });
  // A click on the dimmed page behind the dialog closes it.
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || event.target.isContentEditable;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); if (dialog.open) dialog.close(); else open(); }
    else if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); open(); }
  });
  return button;
}
