// orbit experience's own dropdowns and date picker, in place of the ones each
// browser and phone draws (which look different everywhere and can't be
// styled). Every <select> and <input type="date"> on a page is upgraded when
// it appears, so page code doesn't change: the original control stays in the
// page, hidden, and still holds the value. Reading .value, setting .value and
// listening for "change" work exactly as before.
//
// Keyboard, as people expect from a dropdown: Enter, Space or the arrow keys
// open it; arrows move; Enter chooses; Esc closes; typing jumps to a name.
// The date picker: arrows move a day or a week, Page Up/Down a month.

import { el, icon } from "/app/console.js";

const SELECT_VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
const SELECT_INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
const INPUT_VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
let ids = 0;
let shown = null; // the one open popup: { close(), pop }

// The name a screen reader should read for the new button.
function nameOf(control) {
  if (control.getAttribute("aria-label")) return control.getAttribute("aria-label");
  const label = control.closest("label") ?? (control.id && document.querySelector(`label[for="${control.id}"]`));
  if (!label) return "";
  const copy = label.cloneNode(true);
  for (const n of copy.querySelectorAll("select, input, button, small")) n.remove();
  return copy.textContent.replace(/\s+/g, " ").trim();
}

// The upgraded control keeps its value but leaves the page's tab order.
function retire(control, trigger) {
  control.dataset.ox = "";
  control.tabIndex = -1;
  control.setAttribute("aria-hidden", "true");
  control.addEventListener("focus", () => trigger.focus());
  trigger.hidden = control.hidden;
  if (control.className) trigger.classList.add(...control.className.split(/\s+/).filter(Boolean));
}

function announce(control) {
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

// ---------- One floating panel at a time ----------

function panel(className) {
  const pop = el("div", `ox-pop ${className}`);
  pop.hidden = true;
  pop.addEventListener("mousedown", (event) => { if (!event.target.closest("button")) event.preventDefault(); });
  return pop;
}
function place(pop, anchor) {
  if (!pop.isConnected) document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.minWidth = `${Math.round(r.width)}px`;
  pop.style.maxHeight = "";
  pop.hidden = false;
  const below = innerHeight - r.bottom - 12, above = r.top - 12;
  const up = pop.offsetHeight > below && above > below;
  pop.style.maxHeight = `${Math.max(160, Math.min(380, up ? above : below))}px`;
  pop.style.top = `${up ? r.top - 6 - pop.offsetHeight : r.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.classList.toggle("is-up", up);
}
function openPanel(record) {
  if (shown && shown !== record) shown.close();
  shown = record;
}
const closeShown = () => shown?.close();
document.addEventListener("pointerdown", (event) => {
  if (shown && !shown.pop.contains(event.target) && !shown.trigger.contains(event.target)) closeShown();
}, true);
addEventListener("resize", closeShown);
// Scrolling the page moves the button away from its list, so close it.
document.addEventListener("scroll", (event) => { if (shown && !shown.pop.contains(event.target)) closeShown(); }, true);

// ---------- More actions (⋯) ----------

// A small menu of actions behind a ⋯ button, for cards that have one main
// button and a few rarer ones (Adobe puts these behind "…" too). It floats
// over the page like the dropdowns, so a card's edge never cuts it off.
// items: [{ label, onClick({ button, close }), danger }]. An action that
// needs a second click (such as a new key) can change its own label and
// leave the menu open.
export function moreMenu(name, items) {
  const trigger = el("button", "icon-button ox-more");
  trigger.type = "button";
  trigger.title = name;
  trigger.setAttribute("aria-label", name);
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.append(icon("more"));
  const pop = panel("ox-menu");
  pop.setAttribute("role", "menu");
  pop.setAttribute("aria-label", name);
  const record = {
    pop, trigger,
    close() {
      pop.hidden = true;
      pop.remove();
      trigger.setAttribute("aria-expanded", "false");
      if (shown === record) shown = null;
    },
  };
  const buttons = items.map((item) => {
    const b = el("button", `ox-option${item.danger ? " is-danger" : ""}`, item.label);
    b.type = "button";
    b.tabIndex = -1;
    b.setAttribute("role", "menuitem");
    b.addEventListener("click", () => item.onClick({ button: b, close: () => { record.close(); trigger.focus(); } }));
    return b;
  });
  pop.append(...buttons);
  const open = () => {
    openPanel(record);
    place(pop, trigger);
    pop.style.minWidth = "200px";
    const r = trigger.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8))}px`;
    trigger.setAttribute("aria-expanded", "true");
    buttons[0]?.focus();
  };
  trigger.addEventListener("click", () => (pop.hidden ? open() : record.close()));
  pop.addEventListener("keydown", (event) => {
    const at = buttons.indexOf(document.activeElement);
    const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (go !== undefined) {
      event.preventDefault();
      buttons[(go + buttons.length) % buttons.length].focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      record.close();
      trigger.focus();
    } else if (event.key === "Tab") record.close();
  });
  return trigger;
}

// ---------- Dropdown ----------

function enhanceSelect(select) {
  if ("ox" in select.dataset || select.multiple || select.size > 1) return;
  const trigger = el("button", "ox-select");
  trigger.type = "button";
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const name = nameOf(select);
  if (name) trigger.setAttribute("aria-label", name);
  const text = el("span", "ox-select-text");
  trigger.append(text, icon("chevronDown", "ox-chevron"));
  // Keep the width the page laid out for it, so the bar doesn't jump.
  // As wide as its longest choice, measured once, so the button doesn't
  // change size as the value changes. Measured at the select's natural width
  // (a select stretched to its box would report the box), and never wider
  // than 280px. No percentage: inside a row of inline items a percentage
  // resolves against a box that was sized without it, and spills over its
  // neighbours (the Chart picker on Explore did this).
  const stretched = select.style.width;
  select.style.width = "auto";
  const width = Math.min(280, select.offsetWidth);
  select.style.width = stretched;
  if (width) trigger.style.setProperty("--ox-width", `${width}px`);
  if (select.style.width) trigger.style.width = select.style.width;
  select.after(trigger);
  retire(select, trigger);

  const list = panel("ox-list");
  list.id = `ox-list-${++ids}`;
  list.setAttribute("role", "listbox");
  if (name) list.setAttribute("aria-label", name);
  trigger.setAttribute("aria-controls", list.id);

  const refresh = () => {
    const option = select.options[SELECT_INDEX.get.call(select)];
    text.textContent = option?.text ?? "";
    trigger.classList.toggle("is-empty", !option || option.value === "");
    trigger.disabled = select.disabled;
    trigger.hidden = select.hidden;
  };
  // Code that sets .value or .selectedIndex updates the button too.
  for (const [key, real] of [["value", SELECT_VALUE], ["selectedIndex", SELECT_INDEX]]) {
    Object.defineProperty(select, key, { configurable: true, get() { return real.get.call(this); }, set(v) { real.set.call(this, v); refresh(); } });
  }
  new MutationObserver(refresh).observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["disabled", "hidden", "selected", "label"] });
  select.addEventListener("change", refresh);
  refresh();

  let active = -1, typed = "", typedAt = 0;
  const rows = () => [...list.querySelectorAll("[role=option]")];
  const usable = (i) => !select.options[i]?.disabled;
  const setActive = (i) => {
    active = i;
    for (const row of rows()) row.classList.toggle("is-active", Number(row.dataset.i) === i);
    const row = list.querySelector(`[data-i="${i}"]`);
    if (row) { trigger.setAttribute("aria-activedescendant", row.id); row.scrollIntoView({ block: "nearest" }); }
  };
  const step = (from, by) => {
    for (let i = from + by; i >= 0 && i < select.options.length; i += by) if (usable(i)) return i;
    return from;
  };
  const choose = (i) => {
    if (i !== SELECT_INDEX.get.call(select)) {
      SELECT_INDEX.set.call(select, i);
      refresh();
      announce(select);
    }
    close();
    trigger.focus();
  };
  const close = () => {
    list.hidden = true;
    list.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-activedescendant");
    if (shown?.pop === list) shown = null;
  };
  const open = () => {
    list.replaceChildren();
    let group = null;
    [...select.options].forEach((option, i) => {
      const parent = option.parentElement;
      if (parent.tagName === "OPTGROUP" && parent !== group) { group = parent; list.append(el("div", "ox-group", parent.label)); }
      const row = el("div", "ox-option");
      row.id = `${list.id}-${i}`;
      row.dataset.i = String(i);
      row.setAttribute("role", "option");
      const picked = i === SELECT_INDEX.get.call(select);
      row.setAttribute("aria-selected", String(picked));
      if (option.disabled) row.setAttribute("aria-disabled", "true");
      row.append(el("span", "", option.text));
      if (picked) row.append(icon("check", "ox-tick"));
      row.addEventListener("pointermove", () => { if (active !== i && usable(i)) setActive(i); });
      row.addEventListener("click", () => { if (usable(i)) choose(i); });
      list.append(row);
    });
    openPanel({ close, pop: list, trigger });
    place(list, trigger);
    trigger.setAttribute("aria-expanded", "true");
    setActive(Math.max(0, SELECT_INDEX.get.call(select)));
  };
  trigger.addEventListener("click", () => (list.hidden ? open() : close()));
  trigger.addEventListener("keydown", (event) => {
    const isOpen = !list.hidden;
    const k = event.key;
    if (!isOpen) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(k)) { event.preventDefault(); open(); }
      return;
    }
    if (k === "ArrowDown") { event.preventDefault(); setActive(step(active, 1)); }
    else if (k === "ArrowUp") { event.preventDefault(); setActive(step(active, -1)); }
    else if (k === "Home") { event.preventDefault(); setActive(step(-1, 1)); }
    else if (k === "End") { event.preventDefault(); setActive(step(select.options.length, -1)); }
    else if (k === "Enter" || k === " ") { event.preventDefault(); if (active >= 0) choose(active); }
    else if (k === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    else if (k === "Tab") close();
    else if (k.length === 1 && !event.metaKey && !event.ctrlKey) {
      // Typing a few letters jumps to the first name that starts with them.
      typed = Date.now() - typedAt > 700 ? k.toLowerCase() : typed + k.toLowerCase();
      typedAt = Date.now();
      const found = [...select.options].findIndex((o, i) => usable(i) && o.text.toLowerCase().startsWith(typed));
      if (found >= 0) setActive(found);
    }
  });
}

// ---------- Date picker ----------

const parse = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null);
const isoOf = (d) => d.toISOString().slice(0, 10);
const shortDate = (d) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const DAY = 86_400_000;

function enhanceDate(input) {
  if ("ox" in input.dataset || input.type !== "date") return;
  const trigger = el("button", "ox-select ox-date");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  const name = nameOf(input);
  const text = el("span", "ox-select-text");
  trigger.append(icon("calendar", "ox-cal-icon"), text);
  input.after(trigger);
  retire(input, trigger);

  const refresh = () => {
    const d = parse(INPUT_VALUE.get.call(input));
    text.textContent = d ? shortDate(d) : "Pick a date";
    trigger.classList.toggle("is-empty", !d);
    trigger.setAttribute("aria-label", `${name || "Date"}: ${d ? shortDate(d) : "none"}. Change`);
    trigger.disabled = input.disabled;
  };
  Object.defineProperty(input, "value", { configurable: true, get() { return INPUT_VALUE.get.call(this); }, set(v) { INPUT_VALUE.set.call(this, v); refresh(); } });
  refresh();

  const cal = panel("ox-cal");
  cal.setAttribute("role", "dialog");
  cal.setAttribute("aria-label", name ? `Choose ${name.toLowerCase()} date` : "Choose a date");
  let view = null, focusDay = null;
  const bounds = () => [parse(input.min), parse(input.max)];
  const allowed = (d) => { const [lo, hi] = bounds(); return (!lo || d >= lo) && (!hi || d <= hi); };

  const draw = () => {
    const [lo, hi] = bounds();
    const first = new Date(Date.UTC(view.getUTCFullYear(), view.getUTCMonth(), 1));
    const head = el("div", "ox-cal-head");
    const prev = el("button", "ox-cal-nav");
    prev.type = "button";
    prev.append(icon("chevronLeft"));
    prev.setAttribute("aria-label", "Previous month");
    prev.disabled = Boolean(lo && first <= lo);
    const next = el("button", "ox-cal-nav");
    next.type = "button";
    next.append(icon("chevronRight"));
    next.setAttribute("aria-label", "Next month");
    const nextFirst = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1));
    next.disabled = Boolean(hi && nextFirst > hi);
    prev.addEventListener("click", () => { view = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() - 1, 1)); draw(); });
    next.addEventListener("click", () => { view = nextFirst; draw(); });
    const title = el("strong", "", first.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }));
    title.setAttribute("aria-live", "polite");
    head.append(prev, title, next);

    const grid = el("div", "ox-cal-grid");
    grid.setAttribute("role", "grid");
    for (const w of ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]) grid.append(el("span", "ox-cal-wd", w));
    const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
    for (let i = 0; i < lead; i++) grid.append(el("span"));
    const picked = parse(INPUT_VALUE.get.call(input));
    const today = isoOf(new Date());
    for (let d = new Date(first); d.getUTCMonth() === first.getUTCMonth(); d = new Date(d.getTime() + DAY)) {
      const day = el("button", "ox-cal-day", String(d.getUTCDate()));
      day.type = "button";
      const iso = isoOf(d);
      day.dataset.day = iso;
      day.setAttribute("aria-label", shortDate(d));
      if (picked && iso === isoOf(picked)) day.setAttribute("aria-pressed", "true");
      if (iso === today) day.classList.add("is-today");
      day.disabled = !allowed(d);
      day.tabIndex = iso === focusDay ? 0 : -1;
      day.addEventListener("click", () => pick(iso));
      grid.append(day);
    }
    const foot = el("div", "ox-cal-foot");
    const todayBtn = el("button", "ox-cal-today", "Today");
    todayBtn.type = "button";
    todayBtn.disabled = !allowed(parse(today));
    todayBtn.addEventListener("click", () => pick(today));
    if (lo || hi) foot.append(el("span", "", `${lo ? shortDate(lo) : "…"} to ${hi ? shortDate(hi) : "…"}`));
    foot.append(todayBtn);
    cal.replaceChildren(head, grid, foot);
    cal.querySelector(`[data-day="${focusDay}"]`)?.focus();
  };
  const pick = (iso) => {
    INPUT_VALUE.set.call(input, iso);
    refresh();
    announce(input);
    close();
    trigger.focus();
  };
  // Moves the keyboard by some days, turning the month when needed.
  const move = (days) => {
    const d = new Date(parse(focusDay).getTime() + days * DAY);
    if (!allowed(d)) return;
    focusDay = isoOf(d);
    if (d.getUTCMonth() !== view.getUTCMonth() || d.getUTCFullYear() !== view.getUTCFullYear()) view = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    draw();
  };
  cal.addEventListener("keydown", (event) => {
    const k = event.key;
    if (k === "Escape") { event.preventDefault(); event.stopPropagation(); close(); trigger.focus(); return; }
    if (!event.target.classList.contains("ox-cal-day")) return;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[k];
    if (by) { event.preventDefault(); move(by); }
    else if (k === "PageUp" || k === "PageDown") {
      event.preventDefault();
      const d = parse(focusDay);
      const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (k === "PageUp" ? -1 : 1), Math.min(d.getUTCDate(), 28)));
      if (allowed(to)) { focusDay = isoOf(to); view = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1)); draw(); }
    }
  });
  const close = () => {
    cal.hidden = true;
    cal.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (shown?.pop === cal) shown = null;
  };
  const open = () => {
    const picked = parse(INPUT_VALUE.get.call(input));
    const [, hi] = bounds();
    const start = picked ?? (hi && hi < new Date() ? hi : new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())));
    focusDay = isoOf(start);
    view = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    openPanel({ close, pop: cal, trigger });
    draw();
    place(cal, trigger);
    trigger.setAttribute("aria-expanded", "true");
    cal.querySelector(`[data-day="${focusDay}"]`)?.focus();
  };
  trigger.addEventListener("click", () => (cal.hidden ? open() : close()));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && cal.hidden) { event.preventDefault(); open(); }
  });
}

// ---------- Upgrade what is on the page, and whatever appears later ----------

function scan(root) {
  if (root.tagName === "SELECT") return enhanceSelect(root);
  if (root.tagName === "INPUT") return enhanceDate(root);
  for (const s of root.querySelectorAll?.("select") ?? []) enhanceSelect(s);
  for (const i of root.querySelectorAll?.('input[type="date"]') ?? []) enhanceDate(i);
}
scan(document);
new MutationObserver((records) => {
  for (const r of records) for (const node of r.addedNodes) if (node.nodeType === 1 && !node.classList.contains("ox-pop")) scan(node);
}).observe(document.body, { childList: true, subtree: true });
