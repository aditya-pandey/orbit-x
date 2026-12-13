// The first-visit walkthrough of Overview: the page dims, one part at a time
// is lit, and a card says what it is. Some steps ask you to try the part
// ("hover a slice") and tick when you do. Shown once per browser, and again
// from Help, "Take the tour". Esc ends it, arrow keys move.
//
// How it is drawn: .tour-spot is a box over the lit part whose huge shadow
// dims everything else. Four see-through .tour-wall boxes around it catch
// clicks outside, so the lit part stays usable and nothing else can be
// clicked by mistake. The card sits beside the spot; on phones it goes to
// the top or the bottom, whichever half the lit part isn't in. Positions are set from script (allowed by the CSP: no inline styles).

import { el } from "/app/console.js";
import { hideTip } from "/app/ex.js";

const KEY = "ox-tour";
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// target: selectors, the first one visible is lit. try: what to do, the
// event that counts, on which elements, and what to say once done.
const STEPS = [
  { title: "Welcome to orbit experience", text: "It shows where work is hard for employees, why, and whether a fix helped. This takes about a minute.", welcome: true },
  { target: [".dial"], title: "Flow, the one big number", text: "Every time someone does a task is a moment. Flow is the share of moments that went well. Each slice is a journey: wide means many moments, tall means it flows well.", try: { text: "Hover a slice to see its numbers.", on: "pointerenter", at: ".dial a, .dial-middle", done: "That's it. Click a slice any time to open its journey." } },
  { target: [".dial-facts"], title: "Delivery and Ease", text: "Flow splits in two. Delivery: right first time and on time, our side of the deal. Ease: light and without help, what it cost them.", try: { text: "Hover the small “i” beside a word.", on: "pointerenter", at: ".dial-facts .term", done: "Every new word in orbit explains itself like this." } },
  { target: [".flow-strip"], title: "Where moments were lost", text: "Read FLOW left to right: First time right, Light, On time, Without help, then the person's own word. A moment that missed is counted once, at the first letter it missed, so the losses add up.", try: { text: "Hover a letter.", on: "pointerenter", at: ".flow-tile", done: "Click a letter to see the fixes that would help most." } },
  { target: [".measure-tabs", ".measure-row"], title: "Any number over 12 weeks", text: "Flow, Delivery and Ease, and the standard measures: success rate, steps, time, turnaround, errors and satisfaction.", try: { text: "Pick another tab.", on: "click", at: ".measure-tab, .measure", done: "The chart follows. Green or red only when a change is bigger than chance." } },
  { target: ["#filters"], title: "Slice it", text: "Filter by dates, location, worker type, shift, language and device. Any group under 10 people stays hidden, so nobody can be singled out." },
  { target: [".task-cards"], title: "Every task, weakest first", text: "“Look at” names the promise most often missed. Click a card to see each check against its promise." },
  { target: [".places", ".rail"], title: "Four places", text: "Overview is the summary. Analytics explains why. Actions is where you start a fix and prove it worked. Data shows where the numbers come from, and the privacy rules." },
  { target: ["[aria-label='Help']"], title: "That's the tour", text: "Take it again any time from Help. The full rules for Flow are on Data, Trust.", last: true },
];

const visible = (node) => {
  if (!node) return false;
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(node).visibility !== "hidden";
};
const find = (step) => (step.target ?? []).map((s) => [...document.querySelectorAll(s)].find(visible)).find(Boolean) ?? null;
const later = (ms) => new Promise((r) => setTimeout(r, ms));

let running = false;

export function seenTour() {
  try { return localStorage.getItem(KEY) === "done"; } catch { return true; }
}

export async function startTour() {
  if (running) return;
  running = true;
  const steps = STEPS.filter((s) => s.welcome || s.last || find(s));
  const spot = el("div", "tour-spot");
  const walls = [0, 1, 2, 3].map(() => el("div", "tour-wall"));
  const card = el("div", "tour-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "tour-title");
  card.tabIndex = -1;
  document.body.append(spot, ...walls, card);
  document.documentElement.classList.add("is-touring");
  requestAnimationFrame(() => spot.classList.add("is-on"));
  let at = 0, lit = null, undo = () => {};
  const before = document.activeElement;

  const place = () => {
    const step = steps[at];
    const w = document.documentElement.clientWidth, h = innerHeight, pad = 8;
    const r = lit ? lit.getBoundingClientRect() : { left: w / 2, top: h / 2, width: 0, height: 0 };
    const box = { left: r.left - pad, top: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
    Object.assign(spot.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    spot.classList.toggle("is-empty", !lit);
    // Walls: above, below, left and right of the lit box.
    const sets = [[0, 0, w, Math.max(0, box.top)], [0, box.top + box.height, w, Math.max(0, h - box.top - box.height)], [0, box.top, Math.max(0, box.left), box.height], [box.left + box.width, box.top, Math.max(0, w - box.left - box.width), box.height]];
    walls.forEach((wall, i) => { const [x, y, ww, hh] = lit ? sets[i] : [0, 0, i ? 0 : w, i ? 0 : h]; Object.assign(wall.style, { left: `${x}px`, top: `${y}px`, width: `${ww}px`, height: `${hh}px` }); });
    // The card: below the spot if it fits, else above, else beside; phones get the bottom.
    const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
    let x, y;
    if (!lit || steps[at].welcome) { x = (w - cw) / 2; y = (h - ch) / 2; }
    else if (w < 640) { x = (w - cw) / 2; y = box.top + box.height / 2 > h / 2 ? 16 : h - ch - 16; }
    else {
      x = Math.min(Math.max(16, box.left), w - cw - 16);
      if (box.top + box.height + gap + ch < h - 8) y = box.top + box.height + gap;
      else if (box.top - gap - ch > 8) y = box.top - gap - ch;
      else { y = Math.min(Math.max(16, box.top), h - ch - 16); x = box.left + box.width + gap + cw < w ? box.left + box.width + gap : Math.max(16, box.left - gap - cw); }
    }
    Object.assign(card.style, { left: `${x}px`, top: `${y}px` });
  };

  const end = () => {
    if (ended) return;
    ended = true;
    undo();
    hideTip();
    removeEventListener("resize", place);
    removeEventListener("scroll", place, true);
    document.removeEventListener("keydown", keys, true);
    spot.classList.remove("is-on");
    card.classList.add("is-leaving");
    document.documentElement.classList.remove("is-touring");
    setTimeout(() => { spot.remove(); card.remove(); walls.forEach((w) => w.remove()); }, calm ? 0 : 220);
    try { localStorage.setItem(KEY, "done"); } catch { /* private mode: it shows again next time */ }
    running = false;
    before?.focus?.();
  };

  // turn: only the latest step change draws; a quick second click on Next
  // while the page is still scrolling can't skip a step or run past the end.
  let turn = 0, ended = false;
  const show = async (i) => {
    if (ended || i < 0 || i >= steps.length) return;
    const mine = ++turn;
    undo();
    hideTip();
    at = i;
    const step = { ...steps[at], last: at === steps.length - 1 };
    lit = step.welcome ? null : find(step);
    if (lit) {
      // Scroll only when the part isn't already on screen, and wait for the
      // scroll to stop, so the spot lands where the part ends up.
      // On a "try it" step the card goes below the part, because the
      // tooltip you are asked to open appears above it.
      const r = lit.getBoundingClientRect();
      const wide = innerWidth >= 640;
      const roomBelow = !step.try || !wide || r.bottom + 330 < innerHeight || r.height > innerHeight - 450;
      if (r.top < 70 || r.bottom > innerHeight - 20 || !roomBelow) {
        const stopped = new Promise((done) => { const t = setTimeout(done, 1000); addEventListener("scrollend", () => { clearTimeout(t); done(); }, { once: true }); });
        const behavior = calm ? "auto" : "smooth";
        if (step.try && wide) scrollBy({ top: r.top - 130, behavior }); else lit.scrollIntoView({ block: "center", behavior });
        await stopped;
      }
    }
    if (mine !== turn || ended) return;
    const head = el("div", "tour-head");
    head.append(el("span", "tour-count", step.welcome ? "Tour" : `${at} of ${steps.length - 1}`));
    const close = el("button", "tour-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "End the tour");
    close.addEventListener("click", end);
    head.append(close);
    const parts = [head];
    if (step.welcome) {
      // The word FLOW spells itself out, one letter at a time.
      const word = el("div", "tour-word");
      word.setAttribute("aria-hidden", "true");
      for (const [n, l] of ["F", "L", "O", "W"].entries()) { const b = el("b", "", l); b.style.animationDelay = `${120 + n * 110}ms`; word.append(b); }
      parts.push(word);
    }
    const title = el("h2", "", step.title);
    title.id = "tour-title";
    parts.push(title, el("p", "tour-text", step.text));
    if (step.try) {
      const t = el("p", "tour-try");
      t.setAttribute("aria-live", "polite");
      t.append(el("i", "", ""), el("span", "", step.try.text));
      parts.push(t);
      const targets = [...document.querySelectorAll(step.try.at)];
      const did = () => {
        t.classList.add("is-done");
        t.lastChild.textContent = step.try.done;
        place();
      };
      targets.forEach((n) => n.addEventListener(step.try.on, did, { once: true }));
      undo = () => targets.forEach((n) => n.removeEventListener(step.try.on, did));
    } else undo = () => {};
    const dots = el("div", "tour-dots");
    dots.setAttribute("aria-hidden", "true");
    steps.forEach((_, k) => { if (k) dots.append(el("i", k === at ? "is-on" : k < at ? "is-past" : "")); });
    const foot = el("div", "tour-foot");
    const back = el("button", "ghost sm", step.welcome ? "Not now" : "Back");
    back.type = "button";
    back.addEventListener("click", () => (step.welcome ? end() : show(at - 1)));
    const next = el("button", "primary sm", step.welcome ? "Start the tour" : step.last ? "Done" : "Next");
    next.type = "button";
    next.addEventListener("click", () => (step.last ? end() : show(at + 1)));
    foot.append(step.welcome ? el("span") : dots, el("span", "tour-gap"), back, next);
    parts.push(foot);
    card.replaceChildren(...parts);
    card.classList.toggle("is-welcome", Boolean(step.welcome));
    card.classList.remove("is-in");
    void card.offsetWidth;
    card.classList.add("is-in");
    place();
    next.focus({ preventScroll: true });
  };

  // Tab stays inside the card; Esc ends; arrows move.
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(); }
    else if (e.key === "ArrowRight" && at < steps.length - 1) { e.preventDefault(); show(at + 1); }
    else if (e.key === "ArrowLeft" && at > 0) { e.preventDefault(); show(at - 1); }
    else if (e.key === "Tab") {
      const stops = [...card.querySelectorAll("button")];
      const i = stops.indexOf(document.activeElement);
      if (steps[at].try || i === -1) return;
      e.preventDefault();
      stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    }
  };
  addEventListener("resize", place);
  addEventListener("scroll", place, true);
  document.addEventListener("keydown", keys, true);
  walls.forEach((w) => w.addEventListener("click", () => { card.classList.remove("is-nudge"); void card.offsetWidth; card.classList.add("is-nudge"); }));
  show(0);
}
