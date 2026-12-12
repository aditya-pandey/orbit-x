// Trust: the privacy rules in force, what can be measured today, how the
// score is worked out, and erasing someone's data.

import { el, fetchJson, formatDateTime, formatNumber } from "/app/console.js";
import { hint } from "/app/ex.js";
import { blank } from "/app/filters.js";
import { card, DIMENSIONS, scoreGrid, tile } from "/app/charts.js";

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

// What each transaction can be scored on today.
function readiness(r) {
  return scoreGrid({
    corner: "", columns: Object.values(DIMENSIONS), totalName: "Evidence", totalUnit: "%", yesNo: true,
    rows: r.journeys.flatMap((j) => j.transactions.map((t) => ({ name: t.name, sub: t.system, total: 100 * t.evidence, cells: Object.keys(DIMENSIONS).map((d) => (t.ready[d] ? 100 : null)) }))),
    tip: (row, i, ok) => [`${row.name}: ${Object.values(DIMENSIONS)[i]}`, ok ? "Measured" : "Not enough data yet"],
  });
}

// The seven weights as one bar, and a key that names every part. The numbers
// live in the key only, so a thin part (Group gap, 5%) is named like the rest.
const SHADES = ["#1C2199", "#3036B4", "#4A50C8", "#6A70D6", "#8A90E2", "#AAAFEC", "#C9CCF5"];
function weights(method) {
  const box = el("div");
  const bar = el("div", "weights");
  const key = el("ul", "split-key");
  Object.keys(DIMENSIONS).forEach((d, i) => {
    const w = method.weights[d];
    const part = el("i");
    part.style.width = `${w}%`;
    part.style.background = SHADES[i];
    hint(part, () => [DIMENSIONS[d], `${w}% of a task's score`]);
    bar.append(part);
    const li = el("li");
    const dot = el("i");
    dot.style.background = SHADES[i];
    li.append(dot, el("span", "", DIMENSIONS[d]), el("strong", "", `${w}%`));
    key.append(li);
  });
  box.append(bar, key);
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
  const promises = trust.groupsOnly
    ? [
        ["Groups first", `Nothing is shown below ${method.kMin} people and ${method.nMin} tasks. Only a few named roles can open one employee's profile, and every view is logged.`],
        ["Not for judging people", "No appraisal, discipline or individual review. Awaiting HR, Legal and employee sign-off."],
        ["Only what's needed", "Steps, timings and outcomes. Apps are told never to send names, messages or amounts."],
        ["Filters can't single people out", `A mix of filters that leaves, or leaves out, fewer than ${method.kMin} people shows nothing.`],
        ["Missing data is never zero", `It lowers the evidence. Below ${Math.round(method.minEvidence * 100)}%, there is no score.`],
        ["Normal variation is marked", "Only changes bigger than chance are shown in green or red."],
      ]
    : [["Individual access is on", "A technical workspace with no real employees, opened for testing."]];
  const formula = el("details");
  formula.append(el("summary", "", "The exact formula"), el("pre", "formula", [
    "measure     = 100 x (worst - value) / (worst - target), held between 0 and 100",
    "task        = sum(weight x measure) / sum(weight), only what was measured",
    "journey     = sum(volume x task) / sum(volume)",
    "importance  = reach x log10(1 + uses a month) x 1.5 if critical",
    `EX Index    = min( sum(importance x journey) / sum(importance), weakest critical journey + ${method.cap} )`,
  ].join("\n")), el("p", "quiet-note", `Method ${method.version}, ${method.status === "provisional" ? "provisional" : "approved"}. ${method.source}`));
  const measured = r.journeys.flatMap((j) => j.transactions).filter((t) => t.status === "measured").length;
  const side = el("div", "side w4");
  const score = card("What makes a score", null, weights(method), formula);
  score.id = "score";
  side.append(score, eraseForm(trust));
  const box = $("content");
  box.className = "board";
  box.replaceChildren(
    wide(tile({ name: "Smallest group shown", value: `${method.kMin} people`, note: "Smaller groups stay hidden" }), "w3"),
    wide(tile({ name: "Coverage", value: `${Math.round(r.coverage * 100)}%`, note: "Of journeys, by importance" }), "w3"),
    wide(tile({ name: "Tasks scored", value: String(measured), note: `Of ${r.journeys.flatMap((j) => j.transactions).length} in the pack` }), "w3"),
    wide(tile({ name: "Signals deleted after", value: `${trust.retentionDays} days`, note: "Then removed for good" }), "w3"),
    Object.assign(card("Privacy and quality rules", null, rules(promises)), { id: "privacy" }),
    wide(card("What can be measured today", "Last 28 days", readiness(r)), "w8"),
    side,
  );
}
// The Help menu links to #score and #privacy; they exist only once drawn.
draw().then(() => { if (location.hash) document.querySelector(location.hash)?.scrollIntoView({ block: "start" }); })
  .catch((error) => blank($("content"), "This couldn't be loaded", error.message));
