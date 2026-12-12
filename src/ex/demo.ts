// Makes twelve-plus weeks of invented task runs for the "demo" sandbox, so
// the console can be shown before real data exists. Nothing here describes
// real Maruti Suzuki employees or performance. It writes only to a sandbox
// called demo, and the console labels everything in it as synthetic.

import { randomUUID } from "node:crypto";
import { currentSpace, pool } from "../db.ts";
import { seeded } from "./score.ts";
import { pseudonymFor } from "../identity.ts";

// The first made-up employee ID.
export const DEMO_FIRST_ID = 500001;

const DAYS = 170;
const PEOPLE = 1400;
const DAY = 86_400_000;

type Person = { id: string; persona: string; location: string; language: string; shift: string | null; grade: string; kiosk: number; uses: number };
// What one transaction looks like now, and (`was`) at the start of the period.
type Shape = {
  task: string; perWeek: number; only?: string[];
  steps: number; minutes: number; hours: number | null; switches: number;
  finish: number; returned: number; fail: number; liked: number;
  stops: [string, number][]; errors: string[];
  was?: Partial<Pick<Shape, "steps" | "minutes" | "hours" | "finish" | "fail" | "liked">>;
  // Makes it harder for some groups: multiplies effort and failures.
  harder?: (p: Person, kiosk: boolean) => number;
};

const SHAPES: Shape[] = [
  { task: "view_payslip", perWeek: 190, steps: 4.1, minutes: 1.3, hours: 70, switches: 0.6, finish: 0.95, returned: 0.01, fail: 0.025, liked: 0.72,
    stops: [["sign_in", 6], ["choose_month", 2]], errors: ["PAYROLL_TIMEOUT", "SESSION_EXPIRED"], harder: (_p, kiosk) => (kiosk ? 1.9 : 1) },
  { task: "withdraw_pf", perWeek: 34, steps: 15.5, minutes: 17, hours: 290, switches: 3.1, finish: 0.77, returned: 0.13, fail: 0.06, liked: 0.41,
    stops: [["attach_documents", 8], ["bank_details", 3], ["review", 1]], errors: ["UPLOAD_FAILED", "PF_TRUST_UNAVAILABLE"] },
  { task: "apply_leave", perWeek: 320, steps: 5.2, minutes: 1.6, hours: 27, switches: 0.4, finish: 0.95, returned: 0.03, fail: 0.015, liked: 0.82,
    stops: [["choose_dates", 5], ["left_screen", 3]], errors: ["BALANCE_UNAVAILABLE"], was: { steps: 9.3, minutes: 4.2, hours: 41, finish: 0.87, fail: 0.035, liked: 0.6 },
    harder: (p) => (p.persona === "shopfloor" ? 1.25 : 1) },
  { task: "regularise_attendance", perWeek: 150, only: ["shopfloor", "employee", "office", "manager"], steps: 6.9, minutes: 2.9, hours: 52, switches: 1, finish: 0.88, returned: 0.07, fail: 0.04, liked: 0.56,
    stops: [["choose_reason", 7], ["attach_note", 4]], errors: ["PUNCH_NOT_SYNCED", "TIME_OFFICE_TIMEOUT"], harder: (p) => (p.language === "hi" ? 1.35 : 1) },
  { task: "approve_request", perWeek: 280, only: ["manager", "hr"], steps: 3.4, minutes: 2.6, hours: 58, switches: 1.1, finish: 0.97, returned: 0.02, fail: 0.02, liked: 0.69,
    stops: [["read_request", 3], ["step_up", 2]], errors: ["RINGI_TIMEOUT"], was: { steps: 5.6, minutes: 4.9, hours: 79, liked: 0.55 } },
  { task: "book_meeting", perWeek: 170, only: ["office", "manager", "hr", "field"], steps: 5.4, minutes: 1.9, hours: 1.5, switches: 0.7, finish: 0.92, returned: 0.03, fail: 0.02, liked: 0.74,
    stops: [["choose_room", 5], ["left_screen", 2]], errors: ["ROOM_TAKEN"] },
  { task: "invite_visitor", perWeek: 60, only: ["office", "manager", "hr"], steps: 9.8, minutes: 4.3, hours: 11, switches: 1, finish: 0.89, returned: 0.06, fail: 0.02, liked: 0.63,
    stops: [["visitor_details", 4], ["gate_choice", 2]], errors: ["MSILQG2_TIMEOUT"] },
  { task: "claim_expense", perWeek: 95, only: ["field", "manager", "office"], steps: 17.5, minutes: 19, hours: 160, switches: 2.2, finish: 0.79, returned: 0.11, fail: 0.045, liked: 0.45,
    stops: [["attach_receipts", 9], ["cost_centre", 4], ["review", 1]], errors: ["UPLOAD_FAILED", "Q2T_TIMEOUT"] },
  { task: "raise_case", perWeek: 85, steps: 7.4, minutes: 5.2, hours: 66, switches: 1.6, finish: 0.9, returned: 0.17, fail: 0.03, liked: 0.51,
    stops: [["choose_category", 6], ["describe", 2]], errors: ["ISERVE_TIMEOUT"] },
  { task: "onboarding_step", perWeek: 70, only: ["new_joiner"], steps: 9, minutes: 8.5, hours: 40, switches: 1.9, finish: 0.86, returned: 0.06, fail: 0.04, liked: 0.66,
    stops: [["upload_documents", 5], ["medical_slot", 3]], errors: ["UPLOAD_FAILED"] },
  // Deliberately too few runs to score: shows what "not enough data" looks like.
  { task: "claim_hospitalisation", perWeek: 5, steps: 22, minutes: 31, hours: 300, switches: 2.4, finish: 0.8, returned: 0.2, fail: 0.04, liked: 0.45,
    stops: [["attach_bills", 3]], errors: ["UPLOAD_FAILED"] },
];

const LOCATIONS: [string, number, string][] = [["GGN-PLANT", 28, "plant"], ["MSR-PLANT", 30, "plant"], ["KKD-PLANT", 14, "plant"], ["GGN-HO", 16, "office"], ["RTK-RND", 7, "office"], ["WEST-RO", 5, "field"]];

export async function seedDemo(): Promise<{ people: number; runs: number; events: number }> {
  const space = currentSpace();
  if (space.sandbox !== "demo") throw new Error(`generated data only goes into a sandbox called demo, not ${space.workspaceSlug}/${space.sandbox}`);
  const random = seeded(20261210);
  const pick = <T>(list: [T, number][]): T => {
    let at = random() * list.reduce((n, [, w]) => n + w, 0);
    for (const [value, w] of list) { at -= w; if (at <= 0) return value; }
    return list[list.length - 1]![0];
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  // Times and steps are never negative and have a long right tail.
  const skewed = (mean: number, spread: number) => mean * Math.exp(spread * normal() - (spread * spread) / 2);

  const people: Person[] = Array.from({ length: PEOPLE }, (_, i) => {
    const [location, , kind] = pick(LOCATIONS.map((l) => [l, l[1]]));
    const persona = kind === "plant"
      ? pick([["shopfloor", 62], ["employee", 20], ["manager", 10], ["new_joiner", 7], ["hr", 1]])
      : kind === "office" ? pick([["office", 66], ["manager", 22], ["hr", 6], ["new_joiner", 6]]) : pick([["field", 80], ["manager", 20]]);
    return {
      // Employee IDs 500001 to 501400, stored only as pseudonyms (identity.ts),
      // so someone with profile access can look up "500001" in the Demo.
      id: pseudonymFor(String(DEMO_FIRST_ID + i), space.workspaceSlug), persona, location,
      language: persona === "shopfloor" ? pick([["hi", 78], ["en", 22]]) : pick([["en", 88], ["hi", 10], ["ja", 2]]),
      shift: persona === "shopfloor" ? pick([["A", 1], ["B", 1], ["C", 0.6]]) : "G",
      grade: persona === "manager" ? "L6" : persona === "shopfloor" ? "A3" : "L4",
      kiosk: persona === "shopfloor" ? 0.45 : 0, uses: 0.3 + random() * 1.4,
    };
  });

  // When someone works: their shift, in Indian time, with the usual peaks and
  // quiet Sundays. Without this the demo would show people busy at 3 am.
  const IST = 5.5 * 3_600_000;
  const HOURS: Record<string, [number, number][]> = {
    G: [[8, 4], [9, 10], [10, 12], [11, 11], [12, 7], [13, 4], [14, 8], [15, 10], [16, 9], [17, 5], [18, 2], [20, 1], [21, 1]],
    A: [[6, 6], [7, 5], [8, 4], [9, 7], [10, 4], [11, 5], [12, 4], [13, 6], [14, 5], [17, 1], [19, 2]],
    B: [[12, 1], [14, 6], [15, 5], [16, 4], [17, 7], [18, 4], [19, 5], [20, 4], [21, 6], [22, 4]],
    C: [[0, 4], [1, 4], [2, 3], [3, 3], [4, 4], [5, 6], [6, 3], [20, 1], [21, 2], [22, 7], [23, 5]],
  };
  const workMoment = (age: number, shift: string | null): number => {
    for (;;) {
      const midnight = Math.floor((now - age * DAY + IST) / DAY) * DAY - IST;
      const weekday = new Date(midnight + IST).getUTCDay();
      const plant = shift !== "G";
      if (random() > (weekday === 0 ? (plant ? 0.25 : 0.05) : weekday === 6 ? (plant ? 0.85 : 0.2) : 1)) { age = random() * DAYS; continue; }
      const at = midnight + (pick(HOURS[shift ?? "G"]!.map(([h, w]) => [h, w] as [number, number])) + random()) * 3_600_000;
      if (at < now - 2 * 3_600_000 && at > now - DAYS * DAY) return at;
      age = random() * DAYS;
    }
  };

  type Row = [type: string, at: number, source: string, person: string, payload: object];
  const rows: Row[] = [];
  const now = Date.now();
  for (const p of people) {
    rows.push(["profile.updated", now - DAYS * DAY - 3_600_000, "orbit-server", p.id,
      { persona: p.persona, locationId: p.location, language: p.language, grade: p.grade, ...(p.shift ? { shiftCode: p.shift } : {}) }]);
  }

  let runs = 0;
  // Each attempt, for the screens made at the end (Traffic).
  const seen: { at: number; ended: number; source: string; person: string; task: string }[] = [];
  for (const shape of SHAPES) {
    const pool_: [Person, number][] = people.filter((p) => !shape.only || shape.only.includes(p.persona)).map((p) => [p, p.uses]);
    const total = Math.round((shape.perWeek * DAYS) / 7);
    for (let i = 0; i < total; i++) {
      const person = pick(pool_);
      const at = workMoment(random() * DAYS, person.shift);
      const age = (now - at) / DAY;
      // Improvements arrive as a release about nine weeks ago, not as a smooth line.
      const blend = shape.was ? 1 / (1 + Math.exp((62 - age) / 5)) : 0;
      const value = (key: "steps" | "minutes" | "hours" | "finish" | "fail" | "liked") => {
        const today = shape[key] ?? 0;
        const before = shape.was?.[key];
        return before === undefined || before === null ? today : today + (before - today) * blend;
      };
      const kiosk = random() < person.kiosk;
      const source = kiosk ? "orbit-kiosk" : random() < 0.55 ? "orbit-mobile" : random() < 0.12 ? "neev-portal" : "orbit-web";
      const hard = shape.harder?.(person, kiosk) ?? 1;
      const run = `syn-${shape.task}-${i}`;
      runs += 1;
      rows.push(["task.started", at, source, person.id, { task: shape.task, taskRunId: run }]);
      const minutes = skewed(value("minutes") * (1 + (hard - 1) * 0.8), 0.45);
      const ended = at + minutes * 60_000;
      if (random() < value("fail") * hard) rows.push(["error.shown", at + (ended - at) / 2, source, person.id, { code: shape.errors[Math.floor(random() ** 2 * shape.errors.length)], screen: shape.task, taskRunId: run }]);
      const finished = random() < 1 - (1 - value("finish")) * hard;
      seen.push({ at, ended, source, person: person.id, task: shape.task });
      const steps = Math.max(1, Math.round(skewed(value("steps") * hard, 0.25)));
      if (!finished) {
        rows.push(["task.abandoned", at + (ended - at) * random(), source, person.id, { task: shape.task, taskRunId: run, atStep: pick(shape.stops), clicks: Math.ceil(steps / 2), ms: Math.round(minutes * 30_000) }]);
        if (random() < 0.06) rows.push(["pulse.answered", ended, source, person.id, { task: shape.task, taskRunId: run, helpful: random() < 0.15 }]);
        continue;
      }
      rows.push(["task.completed", ended, source, person.id, { task: shape.task, taskRunId: run, clicks: steps, ms: Math.min(3_600_000, Math.round(minutes * 60_000)), switches: Math.max(0, Math.round(shape.switches + normal() * 0.7)) }]);
      const back = random() < shape.returned;
      if (shape.task === "approve_request") rows.push(["request.committed", ended, "orbit-server", person.id, { taskRunId: run, source: pick([["neev", 5], ["ringi", 3], ["q2t", 2]]), action: back ? "send_back" : "approve", msToDecide: Math.round((shape.hours ?? 1) * 3_600_000) }]);
      if (shape.hours !== null) {
        const hours = skewed(value("hours"), 0.5) * 0.85;
        const resolved = ended + hours * 3_600_000;
        if (resolved < now) rows.push(["request.resolved", resolved, "orbit-server", person.id, { taskRunId: run, outcome: back ? (random() < 0.7 ? "sent_back" : "rejected") : "done", hours: Math.round(hours * 10) / 10 }]);
      }
      if (random() < 0.22) {
        const liked = random() < Math.max(0.05, value("liked") - (hard - 1) * 0.3 - (back ? 0.35 : 0));
        rows.push(["pulse.answered", ended + 4000, source, person.id, { task: shape.task, taskRunId: run, helpful: liked }]);
      }
    }
  }

  // Nudges people saw in the last four weeks, for the Actions page.
  const offers = (await pool.query<{ id: string; placement: string; segment: string | null }>("SELECT o.id, o.placement, s.name AS segment FROM offers o LEFT JOIN segments s ON s.id = o.segment_id WHERE o.active")).rows;
  const inGroup: Record<string, (p: Person) => boolean> = {
    "Supervisors & managers": (p) => p.persona === "manager", "Plant associates": (p) => p.persona === "shopfloor",
    "Gurgaon Plant": (p) => p.location === "GGN-PLANT", "High-frequency approvers": (p) => p.persona === "manager" || p.persona === "hr",
  };
  offers.forEach((offer, i) => {
    const rate = 0.05 + ((i * 7) % 11) / 60;
    for (const p of people) {
      if ((offer.segment && !(inGroup[offer.segment]?.(p) ?? false)) || random() > 0.45) continue;
      for (let k = 0; k < 1 + Math.floor(random() * 3); k++) {
        const at = now - random() * 27 * DAY - 3_600_000;
        rows.push(["nudge.displayed", at, "orbit-web", p.id, { nudgeId: offer.id, placement: offer.placement }]);
        if (random() < rate) rows.push(["nudge.clicked", at + 5000, "orbit-web", p.id, { nudgeId: offer.id, placement: offer.placement }]);
      }
    }
  });

  // People going through the loops that are live: each one walks the steps on
  // its own clock, and may reach the goal while it waits.
  type LoopStep = { kind: string; unit?: string; amount?: number; days?: number; yes?: LoopStep[]; no?: LoopStep[] };
  const loops = (await pool.query<{ id: string; steps: LoopStep[]; goal: string | null }>("SELECT id, steps, goal_event_type AS goal FROM journeys WHERE status = 'live'")).rows;
  const walks: { loop: string; person: string; key: string; status: string; entered: number; since: number; next: number }[] = [];
  for (const loop of loops) {
    for (const person of people.filter((p) => p.persona === "new_joiner" || random() < 0.2)) {
      const entered = now - random() * 45 * DAY;
      let at = entered, steps = loop.steps, prefix = "", i = 0;
      const stop = (status: string, next = at) => walks.push({ loop: loop.id, person: person.id, key: `${prefix}${i}`, status, entered, since: at, next });
      for (;;) {
        const step = steps[i];
        if (!step) { stop("completed"); break; }
        if (step.kind === "branch") {
          const path = random() < 0.45 ? "yes" : "no";
          prefix += `${i}/${path}/`;
          steps = step[path] ?? [];
          i = 0;
          continue;
        }
        const pause = step.kind === "wait" ? (step.amount ?? 1) * (step.unit === "hours" ? DAY / 24 : step.unit === "minutes" ? DAY / 1440 : DAY) : step.kind === "show_offer" ? (step.days ?? 1) * DAY : 0;
        if (at + pause > now) { stop("active", at + pause); break; }
        if (pause && loop.goal && random() < 0.38) { at += random() * pause; stop("converted"); break; }
        at += pause;
        i += 1;
      }
    }
  }

  // Screens people opened, for Traffic: each task's own screen, usually after
  // the home screen, and visits that were only a look around. Made last, so
  // everything above comes out exactly as it did before views were added.
  const SCREEN: Record<string, string> = {
    view_payslip: "/money-services", withdraw_pf: "/money-services", apply_leave: "/leave-apply", regularise_attendance: "/attendance",
    approve_request: "/inbox", book_meeting: "/meeting", invite_visitor: "/workplace-services", claim_expense: "/money-services",
    raise_case: "/health-help", onboarding_step: "/onboarding",
  };
  const LOOKS: [string, number][] = [["/", 10], ["/inbox", 5], ["/me", 3], ["/money-services", 3], ["/search", 2], ["/leave-apply", 2], ["/meeting", 1], ["/health-help", 1], ["/workplace-services", 1]];
  const view = (at: number, source: string, person: string, screen: string) => { if (at < now) rows.push(["screen.viewed", at, source, person, { screen }]); };
  for (const r of seen) {
    // NEEV is its own portal: its pages aren't One App screens.
    if (r.source === "neev-portal") continue;
    if (random() < 0.7) view(r.at - (10 + random() * 50) * 1000, r.source, r.person, "/");
    view(r.at, r.source, r.person, SCREEN[r.task] ?? "/");
    if (random() < 0.4) view(r.ended + (5 + random() * 60) * 1000, r.source, r.person, pick(LOOKS));
  }
  for (const p of people) {
    const looks = Math.round(((p.uses * DAYS) / 7) * 0.5 * random());
    for (let i = 0; i < looks; i++) {
      let at = workMoment(random() * DAYS, p.shift);
      const source = random() < p.kiosk ? "orbit-kiosk" : random() < 0.6 ? "orbit-mobile" : "orbit-web";
      const screens = 1 + Math.floor(random() ** 1.6 * 4);
      for (let k = 0; k < screens; k++) { view(at, source, p.id, k === 0 ? "/" : pick(LOOKS)); at += (8 + random() * 70) * 1000; }
    }
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // The pack gives every sandbox the same write keys, and a key found in two
    // sandboxes is refused everywhere. The demo takes no live signals, so its
    // copies are replaced with values nobody holds.
    await client.query("UPDATE sources SET write_key_hash = 'demo-no-key-' || gen_random_uuid()");
    // Replaces what an earlier run of this script made, and only that.
    // The demo sandbox takes no live signals, so every person in it is made here.
    await client.query("DELETE FROM events WHERE customer_id LIKE 'SYN-%' OR customer_id LIKE 'emp\\_%'");
    for (let i = 0; i < rows.length; i += 5000) {
      const part = rows.slice(i, i + 5000);
      await client.query(
        `INSERT INTO events (type, ts, event_time, client_ts, sent_at, source_id, customer_id, event_id, payload)
         SELECT t, at, at, at, at, s, c, e, p FROM unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::uuid[], $6::jsonb[]) AS x(t, at, s, c, e, p)`,
        [part.map((r) => r[0]), part.map((r) => new Date(r[1])), part.map((r) => r[2]), part.map((r) => r[3]), part.map(() => randomUUID()), part.map((r) => JSON.stringify(r[4]))],
      );
    }
    // Four fixes, so "did it work?" has every answer: two from before the
    // release that made leave and approvals easier, one that changed nothing,
    // and one just begun.
    await client.query("DELETE FROM ex_fixes");
    await client.query(
      `INSERT INTO ex_fixes (task, dimension, how, started_at) VALUES
         ('apply_leave', 'effort', 'process', now() - interval '72 days'),
         ('approve_request', 'speed', 'process', now() - interval '72 days'),
         ('book_meeting', 'completion', 'nudge', now() - interval '30 days'),
         ('withdraw_pf', 'completion', 'nudge', now() - interval '3 days')`);
    await client.query("DELETE FROM journey_runs WHERE person_id LIKE 'SYN-%' OR person_id LIKE 'emp\\_%'");
    for (const w of walks) {
      await client.query(
        `INSERT INTO journey_runs (journey_id, person_id, is_test, step_index, step_key, status, entered_at, step_started_at, next_run_at, ended_at)
         VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8, $9)`,
        [w.loop, w.person, Number(w.key.split("/")[0]), w.key, w.status, new Date(w.entered), new Date(w.since), new Date(w.next), w.status === "active" ? null : new Date(w.since)],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return { people: people.length, runs, events: rows.length };
}
