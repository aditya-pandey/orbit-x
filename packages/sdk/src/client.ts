// The core of the kit, the same on every platform. It keeps the employee's
// consent, a device code, and a queue of signals in storage, and delivers the
// queue in batches, trying again with growing waits when there is no answer.
// react-native.ts and web.ts only add storage, the app's on-screen state and
// how requests go out.
//
// Rules it keeps:
// - Nothing is queued or sent without consent. Saying no clears the queue.
// - No call throws into the app, and no call waits on the network.
// - Signals are written to storage before sending, so closing the app or
//   losing signal loses nothing; they go when the app is next online.

import { isUuid, uuid } from "./ids.js";
import { errorCodeOf, scrub } from "./privacy.js";
import { makeTaskSlot, startTaskRun, type TaskContext, type TaskRun, type TaskSlot, Timer } from "./task.js";
import { fetchTransport, memoryStorage } from "./transport.js";
import type { Consent, Decision, EventPayloads, KeyValueStorage, Notice, OrbitOptions, Person, QueuedEvent } from "./types.js";

export const VERSION = "0.1.0";

const MAX_BATCH_EVENTS = 50;
const MAX_BATCH_BYTES = 56 * 1024;
const PLACEMENT = /^[a-z0-9-]{1,40}$/;
const EMPLOYEE_ID = /^[A-Za-z0-9._@:+-]{1,128}$/;
// The collector's limits on the work facts (pack: profile.updated).
const PROFILE_LIMITS: Record<string, (v: string) => boolean> = {
  persona: (v) => v.length <= 40, locationId: (v) => v.length <= 40, shiftCode: (v) => v.length <= 12,
  grade: (v) => v.length <= 20, language: (v) => v.length >= 2 && v.length <= 12, joinedOn: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v),
};

export type OrbitClient<T extends string = string> = {
  readonly version: string;
  // Resolves once consent and the saved queue are read from storage.
  ready(): Promise<void>;
  consent(granted: boolean): void;
  consentState(): Consent;
  identify(person: Person): void;
  // The person signed out: the next signals get a new device code.
  reset(): void;
  screen(name: string, extra?: { referrerScreen?: string }): void;
  track<K extends keyof EventPayloads>(type: K, payload: EventPayloads[K]): void;
  track(type: string, payload?: Record<string, unknown>): void;
  error(error: unknown, where: { screen: string; taskRunId?: string }): void;
  startTask(task: T, options?: { firstStep?: string; openedAt?: number }): TaskRun<T>;
  taskSlot(task: T, firstStep?: string): TaskSlot<T>;
  // The attempt that ended most recently and hasn't been rated.
  lastTaskRun(): TaskRun<T> | null;
  decide(placement: string, options?: { timeoutMs?: number }): Promise<Decision | null>;
  nudgeShown(decision: Decision | null): void;
  nudgeClicked(decision: Decision | null): void;
  // Sends what is queued now. urgent: the app or page is closing.
  flush(options?: { urgent?: boolean }): Promise<void>;
  // The app came on screen ("active") or left it ("background").
  lifecycle(state: "active" | "background"): void;
  on(listener: (notice: Notice) => void): () => void;
  // Signals waiting to be sent.
  pending(): number;
  stop(): void;
};

type Internal = OrbitOptions & {
  sdk: string;
  // Web pages send the key in the address and as plain text, so the browser
  // needs no extra permission check (CORS preflight) and sendBeacon works.
  simpleRequests?: boolean;
  onScreen?: boolean;
};

export function createClient<T extends string = string>(options: Internal): OrbitClient<T> {
  const base = options.url.replace(/\/+$/, "");
  const storage: KeyValueStorage = options.storage ?? memoryStorage();
  const transport = options.transport ?? fetchTransport;
  const now = options.now ?? Date.now;
  const prefix = options.storagePrefix ?? "orbit.exp.";
  const KEYS = { consent: `${prefix}consent`, visitor: `${prefix}visitor`, queue: `${prefix}queue` };
  const gatherMs = options.gatherMs ?? 500;
  const firstRetryMs = options.firstRetryMs ?? 2000;
  const maxRetryMs = options.maxRetryMs ?? 60_000;
  const maxQueue = options.maxQueue ?? 1000;
  const timeoutMs = options.requestTimeoutMs ?? 10_000;

  let consent: Consent = "unknown";
  let visitorId: string | null = null;
  let queue: QueuedEvent[] = [];
  let loaded = false;
  let stopped = false;
  let flushing = false;
  let onScreen = options.onScreen ?? true;
  let retryDelay = firstRetryMs;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let gatherTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEnded: TaskRun<T> | null = null;
  const waiting: (() => void)[] = [];
  const listeners = new Set<(notice: Notice) => void>();
  const openTimers = new Set<Timer>();

  const log = (message: string, detail?: unknown) => {
    if (options.debug) console.info(`[orbit] ${message}`, ...(detail === undefined ? [] : [detail]));
  };
  const notify = (notice: Notice) => {
    for (const listener of listeners) {
      try { listener(notice); } catch { /* a listener's bug is not ours to throw */ }
    }
  };
  const safely = async (work: () => unknown) => {
    try { await work(); } catch (error) { log("storage failed", error); }
  };

  // Storage is read once; calls made before that wait here, in order.
  const whenReady = (work: () => void) => {
    if (loaded) work();
    else waiting.push(work);
  };
  const ready = (async () => {
    let saved: [string | null, string | null, string | null] = [null, null, null];
    try {
      saved = await Promise.all([storage.getItem(KEYS.consent), storage.getItem(KEYS.visitor), storage.getItem(KEYS.queue)]);
    } catch (error) {
      log("could not read storage; starting empty", error);
    }
    const [c, v, q] = saved;
    if (c === "granted" || c === "denied") consent = c;
    if (isUuid(v)) visitorId = v;
    if (consent === "granted" && q) {
      try {
        const parsed: unknown = JSON.parse(q);
        if (Array.isArray(parsed)) queue = parsed.filter((e): e is QueuedEvent => isUuid(e?.eventId) && isUuid(e?.visitorId) && typeof e?.type === "string");
      } catch { /* a broken queue is dropped */ }
    }
    loaded = true;
    for (const work of waiting.splice(0)) work();
    if (queue.length) {
      log(`${queue.length} signal(s) kept from last time`);
      scheduleFlush();
    }
  })();

  // ---------- Storage ----------

  let saving = Promise.resolve();
  let saveQueued = false;
  // Several changes in a row cost one write.
  const saveQueue = () => {
    if (saveQueued) return;
    saveQueued = true;
    saving = saving.then(() => {
      saveQueued = false;
      return safely(() => (queue.length ? storage.setItem(KEYS.queue, JSON.stringify(queue)) : storage.removeItem(KEYS.queue)));
    });
  };
  const visitor = () => {
    if (!visitorId) {
      visitorId = uuid();
      void safely(() => storage.setItem(KEYS.visitor, visitorId!));
    }
    return visitorId;
  };

  // ---------- Queueing ----------

  const enqueue = (type: string, payload: Record<string, unknown>) => {
    if (stopped) return;
    const at = now();
    whenReady(() => {
      if (consent !== "granted") {
        log(`not sent (${consent === "denied" ? "consent refused" : "no consent yet"}): ${type}`);
        notify({ kind: "dropped", type, reason: "no-consent" });
        return;
      }
      const { clean, removed } = scrub(payload);
      if (removed.length) log(`removed ${removed.join(", ")} from ${type}: personal details never leave the app`);
      const event: QueuedEvent = { eventId: uuid(), visitorId: visitor(), type, timestamp: new Date(at).toISOString(), payload: clean };
      queue.push(event);
      if (queue.length > maxQueue) {
        for (const gone of queue.splice(0, queue.length - maxQueue)) notify({ kind: "dropped", type: gone.type, reason: "queue-full" });
      }
      saveQueue();
      log(`queued ${type}`, clean);
      notify({ kind: "queued", event });
      scheduleFlush();
    });
  };

  // ---------- Delivery ----------

  function scheduleFlush() {
    if (stopped || gatherTimer || retryTimer || consent !== "granted") return;
    gatherTimer = setTimeout(() => { gatherTimer = null; void flush(); }, gatherMs);
  }

  const scheduleRetry = (count: number) => {
    if (stopped) return;
    if (retryTimer) clearTimeout(retryTimer);
    // A little randomness so a thousand phones coming back online don't all knock at once.
    const inMs = Math.round(retryDelay * (0.8 + Math.random() * 0.4));
    retryTimer = setTimeout(() => { retryTimer = null; void flush(); }, inMs);
    retryDelay = Math.min(retryDelay * 2, maxRetryMs);
    log(`no answer; trying ${count} signal(s) again in ${Math.round(inMs / 1000)} s`);
    notify({ kind: "retrying", count, inMs });
  };

  const nextBatch = () => {
    const batch: QueuedEvent[] = [];
    let bytes = 120;
    for (const event of queue) {
      const size = JSON.stringify(event).length + 1;
      if (batch.length && (bytes + size > MAX_BATCH_BYTES || batch.length >= MAX_BATCH_EVENTS)) break;
      batch.push(event);
      bytes += size;
    }
    return batch;
  };

  const forget = (ids: Set<string>) => {
    if (!ids.size) return;
    queue = queue.filter((e) => !ids.has(e.eventId));
    saveQueue();
  };

  const keyed = (path: string) => (options.simpleRequests ? `${base}${path}${path.includes("?") ? "&" : "?"}k=${encodeURIComponent(options.key)}` : `${base}${path}`);
  const headers = (json: boolean): Record<string, string> =>
    options.simpleRequests ? (json ? { "Content-Type": "text/plain" } : {}) : { ...(json ? { "Content-Type": "application/json" } : {}), "X-Orbit-Key": options.key };

  async function flush({ urgent = false }: { urgent?: boolean } = {}): Promise<void> {
    await ready;
    if (flushing || stopped || consent !== "granted") return;
    if (gatherTimer) { clearTimeout(gatherTimer); gatherTimer = null; }
    flushing = true;
    try {
      for (;;) {
        const batch = nextBatch();
        if (!batch.length) return;
        // sentAt is stamped per attempt: the collector uses it to correct the phone's clock.
        const body = JSON.stringify({ sentAt: new Date(now()).toISOString(), sdk: options.sdk, events: batch });
        const answer = await transport({ url: keyed("/collect/batch"), method: "POST", headers: headers(true), body, timeoutMs, keepalive: urgent && body.length < 60_000 });
        const results = (answer.body as { results?: unknown } | null)?.results;
        if (answer.status === 200 && Array.isArray(results)) {
          const done = new Set<string>();
          let again = 0;
          batch.forEach((event, i) => {
            const result = (results[i] ?? { status: 500 }) as { status: number; code?: string; message?: string };
            if (result.status === 200 || result.status === 201) {
              done.add(event.eventId);
              notify({ kind: "delivered", event, duplicate: result.status === 200 });
            } else if (result.status >= 400 && result.status < 500) {
              // Refused for good (wrong shape, unknown type): sending again won't help.
              done.add(event.eventId);
              log(`refused ${event.type}: ${result.code ?? ""} ${result.message ?? ""}`.trim(), event.payload);
              notify({ kind: "rejected", event, status: result.status, ...(result.code ? { code: result.code } : {}), ...(result.message ? { message: result.message } : {}) });
            } else {
              again += 1;
            }
          });
          forget(done);
          log(`sent ${batch.length} signal(s): ${batch.length - again} answered`);
          if (again) return scheduleRetry(again);
          retryDelay = firstRetryMs;
        } else if (answer.status >= 400 && answer.status < 500 && answer.status !== 408 && answer.status !== 429) {
          // The whole request was refused, usually a wrong key: a set-up mistake worth seeing.
          const error = ((answer.body as { error?: { code?: string; message?: string } } | null)?.error) ?? {};
          console.warn(`[orbit] signals refused (${answer.status}) ${error.code ?? ""}: ${error.message ?? "check the write key and address"}`);
          forget(new Set(batch.map((e) => e.eventId)));
          for (const event of batch) notify({ kind: "rejected", event, status: answer.status, ...(error.code ? { code: error.code } : {}), ...(error.message ? { message: error.message } : {}) });
        } else {
          return scheduleRetry(batch.length);
        }
      }
    } finally {
      flushing = false;
      // Signals that arrived while the last batch was out.
      if (queue.length && !retryTimer) scheduleFlush();
    }
  }

  // ---------- Tasks ----------

  const taskContext: TaskContext = {
    send: enqueue,
    now,
    onScreen: () => onScreen,
    open: openTimers,
    ended: (run) => { lastEnded = run as TaskRun<T>; },
    log,
  };
  const startTask = (task: T, opts: { firstStep?: string; openedAt?: number } = {}) => {
    const run = startTaskRun(taskContext, task, opts);
    const rate = run.rate;
    // Rating an attempt takes it off "last attempt not yet rated".
    return Object.assign(run, { rate: (answer: Parameters<TaskRun<T>["rate"]>[0]) => { if (lastEnded === run) lastEnded = null; rate(answer); } });
  };

  // ---------- The client ----------

  const client: OrbitClient<T> = {
    version: VERSION,
    ready: () => ready,
    consent(granted) {
      whenReady(() => {
        consent = granted ? "granted" : "denied";
        void safely(() => storage.setItem(KEYS.consent, consent));
        log(`consent ${consent}`);
        if (!granted) {
          queue = [];
          visitorId = null;
          void safely(() => storage.removeItem(KEYS.queue));
          void safely(() => storage.removeItem(KEYS.visitor));
          if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
          if (gatherTimer) { clearTimeout(gatherTimer); gatherTimer = null; }
        } else {
          scheduleFlush();
        }
      });
    },
    consentState: () => consent,
    identify(person) {
      const id = typeof person?.employeeId === "string" ? person.employeeId.trim() : "";
      if (!EMPLOYEE_ID.test(id)) {
        log("identify needs the employee ID (letters, digits and . _ @ : + -), not a name");
        notify({ kind: "dropped", type: "user.identified", reason: "invalid" });
        return;
      }
      enqueue("user.identified", { customerId: id });
      const facts: Record<string, string> = {};
      for (const [field, fits] of Object.entries(PROFILE_LIMITS)) {
        const value = (person as Record<string, unknown>)[field];
        if (typeof value !== "string" || !value.trim()) continue;
        if (fits(value.trim())) facts[field] = value.trim();
        else log(`identify: ${field} is too long or in the wrong form; left out`);
      }
      if (Object.keys(facts).length) enqueue("profile.updated", facts);
    },
    reset() {
      whenReady(() => {
        visitorId = null;
        void safely(() => storage.removeItem(KEYS.visitor));
        lastEnded = null;
        log("reset: the next signals belong to a new person");
      });
    },
    screen(name, extra = {}) {
      if (typeof name !== "string" || !name) return;
      enqueue("screen.viewed", { screen: name.slice(0, 160), ...(extra.referrerScreen ? { referrerScreen: extra.referrerScreen.slice(0, 160) } : {}) });
    },
    track(type: string, payload: Record<string, unknown> = {}) {
      if (typeof type !== "string" || !type || type.length > 80) return;
      enqueue(type, payload && typeof payload === "object" ? payload : {});
    },
    error(error, where) {
      enqueue("error.shown", { code: errorCodeOf(error), screen: where.screen, ...(where.taskRunId ? { taskRunId: where.taskRunId } : {}) });
    },
    startTask,
    taskSlot: (task, firstStep = "start") => makeTaskSlot(startTask, task, firstStep),
    lastTaskRun: () => lastEnded,
    async decide(placement, { timeoutMs: wait = 1500 } = {}) {
      if (!PLACEMENT.test(placement)) {
        log(`decide: "${placement}" is not a spot name (lowercase letters, digits and dashes)`);
        return null;
      }
      await ready;
      if (consent !== "granted" || stopped) return null;
      const query = `visitorId=${encodeURIComponent(visitor())}&placement=${encodeURIComponent(placement)}`;
      const answer = await transport({ url: keyed(`/api/decide?${query}`), method: "GET", headers: headers(false), timeoutMs: wait });
      const decision = answer.body as Decision | null;
      if (answer.status !== 200 || !decision || typeof decision !== "object") {
        log(`decide ${placement}: no answer; the app keeps its default`);
        return null;
      }
      log(`decide ${placement}: ${decision.offer ? decision.offer.name ?? decision.offer.id : "nothing"}`, decision.reason);
      return { placement, offer: decision.offer ?? null, ...(decision.reason ? { reason: decision.reason } : {}) };
    },
    nudgeShown(decision) {
      if (decision?.offer) enqueue("nudge.displayed", { placement: decision.placement, nudgeId: decision.offer.id });
    },
    nudgeClicked(decision) {
      if (decision?.offer) enqueue("nudge.clicked", { placement: decision.placement, nudgeId: decision.offer.id });
    },
    flush,
    lifecycle(state) {
      if (state === "active") {
        onScreen = true;
        for (const timer of openTimers) timer.resume();
        // Back on screen is a good moment to try again, without waiting out the timer.
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        void flush();
      } else {
        onScreen = false;
        for (const timer of openTimers) timer.pause();
        void flush({ urgent: true });
      }
    },
    on(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    pending: () => queue.length,
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (gatherTimer) clearTimeout(gatherTimer);
      retryTimer = gatherTimer = null;
    },
  };
  if (!options.key) console.warn("[orbit] no write key: every signal will be refused");
  return client;
}
