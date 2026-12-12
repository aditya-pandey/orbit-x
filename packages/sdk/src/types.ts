// The shapes the kit works with. The event names and limits match the signal
// shapes in the platform's pack (packs/msil-orbit.json): a signal that doesn't
// match is refused by the collector, so the kit checks the same limits first.

// granted and denied are the employee's answer; unknown means not asked yet.
// Nothing is sent unless it is granted.
export type Consent = "granted" | "denied" | "unknown";

// Where the kit keeps its queue, consent and device code between launches.
// AsyncStorage (React Native) and localStorage (web) both fit this shape.
export interface KeyValueStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

// One web request, and its answer. status 0 means no answer (offline,
// timed out, server down).
export type OutgoingRequest = {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  // Lets a browser finish the request while the page closes.
  keepalive?: boolean;
};
export type IncomingResponse = { status: number; body: unknown };
export type Transport = (request: OutgoingRequest) => Promise<IncomingResponse>;

// Work facts about the signed-in employee, used to compare groups. The
// employee ID is turned into a code by the collector; nothing here is a name.
export type Person = {
  employeeId: string;
  persona?: string;
  locationId?: string;
  shiftCode?: string;
  grade?: string;
  language?: string;
  // YYYY-MM-DD
  joinedOn?: string;
};

// A short message the platform picked for one spot in the app.
export type Offer = { id: string; name?: string; headline: string; body: string; ctaLabel: string; ctaTarget: string };
export type Decision = { placement: string; offer: Offer | null; reason?: string };

// One signal waiting to be sent, exactly as the collector receives it.
export type QueuedEvent = {
  eventId: string;
  visitorId: string;
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
};

// What the kit tells listeners (and the debug log) as it works.
export type Notice =
  | { kind: "queued"; event: QueuedEvent }
  | { kind: "delivered"; event: QueuedEvent; duplicate: boolean }
  | { kind: "rejected"; event: QueuedEvent; status: number; code?: string; message?: string }
  | { kind: "retrying"; count: number; inMs: number }
  | { kind: "dropped"; type: string; reason: "no-consent" | "queue-full" | "invalid" };

// The signals an app sends by name. Task signals come from startTask, so an
// app rarely sends those itself.
export type EventPayloads = {
  "screen.viewed": { screen: string; referrerScreen?: string; channel?: "web" | "mobile" | "kiosk" };
  "flow.step": { flow: string; step: string };
  "search.submitted": { resultCount: number };
  "search.queried": { scope: string; resultsCount: number };
  "approval.decided": { source: string; action: string; undone: boolean };
  "experiment.exposed": { experimentKey: string; variant: "control" | "treatment" };
  "error.shown": { code: string; screen: string; taskRunId?: string };
  "pulse.answered": { task: string; helpful: boolean; rating?: 1 | 2 | 3 | 4 | 5; taskRunId?: string };
  "shift.checked_in": { shiftCode: string; locationId?: string };
  "payslip.viewed": { cycle: string };
  "kiosk.qr_scanned": { locationId: string };
};

export type OrbitOptions = {
  // The app's write key from the console (Data, Connected apps).
  key: string;
  // The platform's address, such as https://ex.example.in
  url: string;
  storage?: KeyValueStorage;
  transport?: Transport;
  // Log what the kit does to the console.
  debug?: boolean;
  // Wait this long after a signal so several go in one request.
  gatherMs?: number;
  firstRetryMs?: number;
  maxRetryMs?: number;
  // Oldest signals are dropped past this many (about a week of heavy use).
  maxQueue?: number;
  requestTimeoutMs?: number;
  // Keys in storage start with this.
  storagePrefix?: string;
  // For tests: the clock.
  now?: () => number;
};
