// Task runs: one attempt by one person to get one thing done ("apply for
// leave"). Every signal of an attempt carries the same taskRunId, and the
// platform scores attempts: taps give ACT (average clicks per task) and active
// time gives ACTT (average time per task).
//
// Time only counts while the app is on screen. When the app goes to the
// background the clock pauses, so lunch with a form open doesn't count.

import { errorCodeOf } from "./privacy.js";
import { uuid } from "./ids.js";

export type TaskRun<T extends string = string> = {
  readonly id: string;
  readonly task: T;
  readonly ended: boolean;
  // One tap, or one field filled in.
  click(): void;
  // Where the person is now: a fixed name such as "choose_dates", never what they typed.
  step(name: string): void;
  // An error the person saw. Pass whatever was thrown; only its code is sent.
  error(error: unknown): void;
  // switches: how many other apps or systems the person had to go to on the way.
  complete(extra?: { switches?: number }): void;
  // Without a name, reports the last step reached.
  abandon(atStep?: string): void;
  // How it went, asked once, during or after the attempt.
  rate(answer: { helpful: boolean; rating?: 1 | 2 | 3 | 4 | 5 }): void;
};

// One place in the app where a task can be done, possibly several times over
// (file a claim, then file another). Holds at most one open attempt.
export type TaskSlot<T extends string = string> = {
  // Begins an attempt if none is open.
  begin(openedAt?: number): TaskRun<T>;
  // A tap or field, at a named step. Begins an attempt if none is open.
  touch(step?: string): void;
  current(): TaskRun<T> | null;
  complete(extra?: { switches?: number }): void;
  error(error: unknown): void;
  // Ends the open attempt unfinished, for a cancel button.
  abandon(): void;
  // Run when the screen appears; the function it returns runs when the screen
  // goes away and ends an open attempt as given up.
  open(beginNow: boolean): () => void;
};

// The limits the collector accepts (the pack's task signal shapes).
const MAX_MS = 3_600_000;
const MAX_CLICKS = 500;
const MAX_SWITCHES = 50;
const whole = (n: number, max: number) => Math.min(max, Math.max(0, Math.round(n)));
const STEP = /^[A-Za-z0-9_.:-]{1,80}$/;

type Send = (type: string, payload: Record<string, unknown>) => void;

// What the client gives a run: how to send, the clock, whether the app is on
// screen, and where to register so the clock can pause.
export type TaskContext = {
  send: Send;
  now: () => number;
  onScreen: () => boolean;
  open: Set<Timer>;
  ended: (run: TaskRun<string>) => void;
  log: (message: string) => void;
};

// The active-time clock of one run.
export class Timer {
  private total = 0;
  private since: number | null;
  private readonly now: () => number;
  constructor(now: () => number, onScreen: boolean, head = 0) {
    this.now = now;
    this.total = Math.max(0, head);
    this.since = onScreen ? now() : null;
  }
  pause() { if (this.since !== null) { this.total += this.now() - this.since; this.since = null; } }
  resume() { if (this.since === null) this.since = this.now(); }
  ms() { return this.total + (this.since === null ? 0 : this.now() - this.since); }
}

// openedAt: when the person opened what they are acting on, if before now.
export function startTaskRun<T extends string>(ctx: TaskContext, task: T, options: { firstStep?: string; openedAt?: number } = {}): TaskRun<T> {
  const id = uuid();
  const head = options.openedAt === undefined ? 0 : ctx.now() - options.openedAt;
  const timer = new Timer(ctx.now, ctx.onScreen(), head);
  ctx.open.add(timer);
  let clicks = 0;
  let step = options.firstStep && STEP.test(options.firstStep) ? options.firstStep : "start";
  let ended = false;
  let rated = false;
  const effort = () => ({ clicks: whole(clicks, MAX_CLICKS), ms: whole(timer.ms(), MAX_MS) });
  const end = () => { ended = true; ctx.open.delete(timer); timer.pause(); };
  const run: TaskRun<T> = {
    id,
    task,
    get ended() { return ended; },
    click() { if (!ended) clicks += 1; },
    step(name) {
      if (STEP.test(name)) step = name;
      else ctx.log(`step names are fixed codes like "choose_dates"; ignored "${String(name).slice(0, 20)}"`);
    },
    error(error) { ctx.send("error.shown", { code: errorCodeOf(error), screen: task, taskRunId: id }); },
    complete(extra) {
      if (ended) return;
      const switches = extra?.switches === undefined ? {} : { switches: whole(extra.switches, MAX_SWITCHES) };
      const measured = effort();
      end();
      if (!rated) ctx.ended(run);
      ctx.send("task.completed", { task, taskRunId: id, ...measured, ...switches });
    },
    abandon(atStep) {
      if (ended) return;
      const measured = effort();
      end();
      if (!rated) ctx.ended(run);
      ctx.send("task.abandoned", { task, taskRunId: id, ...measured, atStep: atStep && STEP.test(atStep) ? atStep : step });
    },
    rate({ helpful, rating }) {
      if (rated) return;
      rated = true;
      const score = rating !== undefined && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? { rating } : {};
      ctx.send("pulse.answered", { task, taskRunId: id, helpful: Boolean(helpful), ...score });
    },
  };
  ctx.send("task.started", { task, taskRunId: id });
  return run;
}

export function makeTaskSlot<T extends string>(start: (task: T, options: { firstStep?: string; openedAt?: number }) => TaskRun<T>, task: T, firstStep: string): TaskSlot<T> {
  let run: TaskRun<T> | null = null;
  const begin = (openedAt?: number) => {
    if (!run || run.ended) run = start(task, openedAt === undefined ? { firstStep } : { firstStep, openedAt });
    return run;
  };
  return {
    begin,
    touch(step) {
      const r = begin();
      r.click();
      if (step) r.step(step);
    },
    current: () => (run && !run.ended ? run : null),
    complete(extra) { run?.complete(extra); run = null; },
    error(error) { run?.error(error); },
    abandon() { run?.abandon(); run = null; },
    open(beginNow) {
      // Waits a moment because React's development mode opens, closes and
      // reopens every screen at once, which would report a false give-up.
      const timer = beginNow ? setTimeout(() => begin(), 0) : undefined;
      return () => {
        clearTimeout(timer);
        run?.abandon();
        run = null;
      };
    },
  };
}
