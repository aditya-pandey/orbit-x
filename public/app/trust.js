// Trust: the privacy rules in force, what can be measured today, how Flow
// is worked out, and erasing someone's data.

import { el, fetchJson, formatDateTime, formatNumber } from "/app/console.js";
import { CHECK_INFO, duration, hint, LETTER_INFO, minutes } from "/app/ex.js";
import { blank } from "/app/filters.js";
import { card, scoreGrid, tile } from "/app/charts.js";
import { dataTable } from "/app/table.js";

const $ = (id) => document.getElementById(id);

function rules(items) {
  const list = el("dl", "rules");
  for (const [title, text] of items) {
    const div = el("div");
    div.append(el("dt", "", title), el("dd", "", text));
    list.append(div);
  }
  return list;
}

// Which checks each task can be judged on today.
const READY = { measured: "Measured", thin: "Not enough data yet", "not picked": "Not promised for this task", "not linked": "Needs the IT and HR ticket systems linked", hidden: "Fewer than 10 people" };
function readiness(r) {
  const keys = Object.keys(CHECK_INFO);
  return scoreGrid({
    corner: "", columns: keys.map((k) => CHECK_INFO[k].name), totalName: "Measured", totalUnit: "%", yesNo: true,
    rows: r.journeys.flatMap((j) => j.transactions.map((t) => ({ name: t.name, sub: t.system, total: 100 * t.evidence, ready: t.ready, cells: keys.map((k) => (t.ready[k] === "measured" ? 100 : null)) }))),
    tip: (row, i) => [`${row.name}: ${CHECK_INFO[keys[i]].name}`, READY[row.ready[keys[i]]] ?? ""],
  });
}

// How Flow is worked out: the letters and their checks, the rules, and every
// task's promise. The same words as the method document and the FLOW deck.
function letters() {
  const list = el("dl", "rules flow-rules");
  for (const key of ["F", "L", "O", "W"]) {
    const div = el("div");
    const checks = Object.values(CHECK_INFO).filter((c) => c.stage === key).map((c) => c.name.toLowerCase());
    const dt = el("dt");
    dt.append(el("b", "check-letter", key), ` ${LETTER_INFO[key].name}`);
    div.append(dt, el("dd", "", `${LETTER_INFO[key].question} Checks: ${checks.join(", ")}.${key === "W" ? " Not measured until the ticket systems are linked." : ""}`));
    list.append(div);
  }
  return list;
}
function promises(method) {
  const rows = method.journeys.flatMap((j) => j.transactions.map((t) => ({ ...t, journey: j.name })));
  const or = (v, text) => (v === undefined ? el("span", "none", "Not checked") : text);
  return dataTable({
    caption: "What each task promises", rows,
    columns: [
      { key: "name", name: "Task", cell: (t) => { const s = el("span", "", t.name); s.append(el("small", "", t.journey)); return s; } },
      { key: "steps", name: "Steps", num: true, cell: (t) => or(t.promise.steps, `${t.promise.steps} or fewer`) },
      { key: "minutes", name: "Time on task", num: true, cell: (t) => or(t.promise.minutes, `${minutes(t.promise.minutes)} or less`) },
      { key: "hours", name: "Turnaround", num: true, extra: true, cell: (t) => or(t.promise.hours, `${duration(t.promise.hours)} or less`) },
      { key: "switches", name: "App switches", num: true, extra: true, cell: (t) => or(t.promise.switches, t.promise.switches === 0 ? "None" : `${t.promise.switches} or fewer`) },
    ],
  });
}
function howFlow(method) {
  const box = card("How Flow is worked out", `Method ${method.version}, ${method.status === "provisional" ? "provisional" : "approved"}`);
  box.id = "score";
  const intro = el("p", "flow-sentence", "Flow is the share of moments where someone got a thing done right first time, with little effort, on time, and without needing help.");
  const left = el("div", "flow-how");
  left.append(intro, letters(), rules([
    ["The person's word wins", "A moment rated unhappy didn't flow, whatever the numbers say."],
    ["Read the word left to right", "A moment that misses several letters is lost once, at the first, so the losses add up."],
    ["Every moment counts once", "No weights. Busy tasks count more because more people live them."],
    ["A moment is one try at one thing", `Trying again within ${method.retryHours} hours is the same moment, and isn't first time right.`],
    ["A floor for critical journeys", `A critical journey under ${method.floor}% is flagged on its own, however good the rest is.`],
  ]));
  const formula = el("details");
  formula.append(el("summary", "", "The exact rules"), el("pre", "formula", [
    "moment    = one person, one task, from first tap until done or left",
    `            (an unfinished try, then another within ${method.retryHours} h = one moment)`,
    "F         = finished, not sent back, not tried again, and no error shown",
    "L         = steps <= promise, and app switches <= promise",
    "O         = time on task <= promise, and turnaround <= promise",
    "W         = no IT or HR ticket within 2 days        (not measured yet)",
    "flowed    = F and L and O and W, and not rated unhappy",
    "Flow      = flowed moments / all moments",
    "Delivery  = moments passing F and O / all moments",
    "Ease      = moments passing L and W / all moments",
    "range     = Wilson 95% interval of the share",
    "",
    "A check counts against a moment only when it was measured and missed.",
    "Over a promise is a miss even if unfinished; within it counts once done.",
  ].join("\n")), el("p", "quiet-note", method.source));
  left.append(formula);
  const right = el("div", "flow-promises");
  right.append(el("h3", "", "What each task promises"), promises(method));
  const two = el("div", "flow-two");
  two.append(left, right);
  box.append(two);
  return box;
}

function eraseForm(trust) {
  const box = card("Erase one person's data", "DPDP requests");
  box.append(el("p", "quiet-note", "Type the employee ID exactly. You'll see only how much was deleted. This can't be undone."));
  const form = el("form", "erase");
  const input = el("input");
  input.type = "text";
  input.required = true;
  input.autocomplete = "off";
  input.setAttribute("aria-label", "Employee ID");
  input.placeholder = "Employee ID";
  const button = el("button", "danger-outline", "Erase");
  button.type = "submit";
  const message = el("p", "quiet-note");
  message.setAttribute("aria-live", "polite");
  let armedFor = null;
  input.addEventListener("input", () => { armedFor = null; button.textContent = "Erase"; });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const id = input.value.trim();
    if (armedFor !== id) {
      armedFor = id;
      button.textContent = `Erase ${id} for good`;
      return;
    }
    button.disabled = true;
    try {
      const response = await fetch("/api/ex/erase", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId: id }) });
      const answer = await response.json();
      if (!response.ok) throw new Error(answer.error?.message ?? "That didn't work.");
      message.textContent = `Erased. ${formatNumber(answer.eventsDeleted)} signals deleted.`;
      input.value = "";
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
      armedFor = null;
      button.textContent = "Erase";
    }
  });
  form.append(input, button);
  box.append(form, message);
  if (trust.erasures?.requests) box.append(el("p", "quiet-note", `${trust.erasures.requests} requests done, the last on ${formatDateTime(trust.erasures.last)}.`));
  return box;
}

async function draw() {
  const [trust, method] = await Promise.all([fetchJson("/api/ex/trust"), fetchJson("/api/ex/method")]);
  const { readiness: r } = trust;
  const wide = (node, size) => { node.classList.add(size); return node; };
  const privacy = trust.groupsOnly
    ? [
        ["Groups first", `Nothing is shown below ${method.kMin} people and ${method.nMin} moments. Only a few named roles can open one employee's profile, and every view is logged.`],
        ["Not for judging people", "No appraisal, discipline or individual review. Awaiting HR, Legal and employee sign-off."],
        ["Only what's needed", "Steps, timings and outcomes. Apps are told never to send names, messages or amounts."],
        ["Filters can't single people out", `A mix of filters that leaves, or leaves out, fewer than ${method.kMin} people shows nothing.`],
        ["Missing data is never a miss", "A check with no reading drops out for that moment. It never counts against it, and is never guessed."],
        ["Normal variation is marked", "Only changes bigger than chance are shown in green or red."],
      ]
    : [["Individual access is on", "A technical workspace with no real employees, opened for testing."]];
  const all = r.journeys.flatMap((j) => j.transactions);
  const measured = all.filter((t) => t.status === "measured").length;
  const side = el("div", "side w4");
  side.append(eraseForm(trust));
  const box = $("content");
  box.className = "board";
  box.replaceChildren(
    wide(tile({ name: "Smallest group shown", value: `${method.kMin} people`, note: "Smaller groups stay hidden" }), "w3"),
    wide(tile({ name: "Moments", value: formatNumber(r.moments ?? 0), note: "Last 28 days, every one counted once" }), "w3"),
    wide(tile({ name: "Tasks with a Flow", value: String(measured), note: `Of ${all.length} in the method` }), "w3"),
    wide(tile({ name: "Signals deleted after", value: `${trust.retentionDays} days`, note: "Then removed for good" }), "w3"),
    howFlow(method),
    Object.assign(card("Privacy and quality rules", null, rules(privacy)), { id: "privacy" }),
    wide(card("What can be measured today", "Last 28 days", readiness(r)), "w8"),
    side,
  );
}
// The Help menu links to #score and #privacy; they exist only once drawn.
draw().then(() => { if (location.hash) document.querySelector(location.hash)?.scrollIntoView({ block: "start" }); })
  .catch((error) => blank($("content"), "This couldn't be loaded", error.message));
