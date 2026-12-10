// Destinations (Adobe: audience activation). When someone enters or leaves
// an audience linked to a destination, the change goes into an outbox
// (destination_queue) in the same transaction, and this worker posts it to
// the destination's address: in batches, in order, signed, and retried with
// growing gaps until it's accepted.

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type pg from "pg";
import { currentSpace, pool } from "./db.ts";
import { forEachSpace } from "./spaces.ts";

type Log = { info: (message: string) => void; error: (message: string) => void };
const isProduction = process.env.NODE_ENV === "production";
const TICK_MS = 5_000;
const BATCH = 200;
const TIMEOUT_MS = 10_000;
const FIRST_RETRY_S = 30;
const MAX_RETRY_S = 3_600;

// ---------- Where we may send (no SSRF) ----------

// A webhook address is typed by a console user, and our server then calls
// it. Without care, that's a way to make our server reach places only it
// can reach: the database, the cloud's metadata service (169.254.169.254),
// other internal machines. This is called SSRF (server-side request
// forgery). So only public internet addresses are allowed, over HTTPS.
const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

const LOOPBACK = (ip: string) => ip === "::1" || ip.startsWith("127.");

function isPrivate(ip: string): boolean {
  // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is checked as IPv4.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return PRIVATE.check(mapped[1]!, "ipv4");
  return PRIVATE.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}

// null if orbit experience may send there, otherwise why not. Checked when saving and
// again before every delivery (a name's address can change).
export async function destinationUrlProblem(raw: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "that isn't a web address";
  }
  if (url.username || url.password) return "the address can't contain a user name or password";
  const local = url.hostname === "localhost" || LOOPBACK(url.hostname.replace(/^\[|\]$/g, ""));
  // Locally (not in production), http://localhost is allowed for testing.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local && !isProduction)) return "use an https:// address";
  let addresses: string[];
  try {
    addresses = isIP(url.hostname.replace(/^\[|\]$/g, "")) ? [url.hostname.replace(/^\[|\]$/g, "")] : (await lookup(url.hostname, { all: true })).map((a) => a.address);
  } catch {
    return `can't find ${url.hostname}`;
  }
  for (const ip of addresses) {
    if (LOOPBACK(ip) && !isProduction) continue;
    if (isPrivate(ip)) return `${url.hostname} is a private or internal address`;
  }
  return null;
}

export const newSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

// The receiver recomputes this with the same secret and compares. The time
// is signed too, so an old delivery can't be replayed later.
export function signature(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

// ---------- Filling the outbox ----------

// Called inside the audience's own transaction (segments.ts), so a change
// is queued exactly when it happens. Test people are only sent where the
// workspace accepts test traffic (the smoke tests).
export async function queueChanges(client: pg.PoolClient, segmentId: string, change: "entered" | "exited", people: { person_id: string; is_test: boolean }[]): Promise<void> {
  const allowTest = currentSpace().settings.allowTestTraffic;
  const ids = people.filter((p) => allowTest || !p.is_test).map((p) => p.person_id);
  if (!ids.length) return;
  await client.query(
    `INSERT INTO destination_queue (destination_id, segment_id, person_id, change)
     SELECT d.destination_id, $1, x.person_id, $2
       FROM destination_audiences d CROSS JOIN unnest($3::text[]) AS x(person_id)
      WHERE d.segment_id = $1`,
    [segmentId, change, ids],
  );
}

// Linking an audience sends everyone already in it, as "entered".
export async function linkAudience(destinationId: string, segmentId: string): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const added = await client.query(
      "INSERT INTO destination_audiences (destination_id, segment_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [destinationId, segmentId],
    );
    let queued = 0;
    if (added.rowCount) {
      const result = await client.query(
        `INSERT INTO destination_queue (destination_id, segment_id, person_id, change)
         SELECT $1, $2, m.person_id, 'entered' FROM segment_members m
          WHERE m.segment_id = $2 AND m.exited_at IS NULL AND ($3 OR NOT m.is_test)
          ORDER BY m.entered_at`,
        [destinationId, segmentId, currentSpace().settings.allowTestTraffic],
      );
      queued = result.rowCount ?? 0;
    }
    await client.query("COMMIT");
    return queued;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// ---------- Delivering ----------

type Destination = { id: string; name: string; url: string; secret: string; attributes: string[]; failures: number };
type QueueRow = { id: string; segment_id: string; segment_name: string; person_id: string; change: string; changed_at: Date; customer_id: string | null; attributes: Record<string, unknown> | null };

type Sent = { ok: boolean; status: number | null; error: string | null; ms: number };

// One signed POST. Redirects aren't followed (they could lead inside).
async function post(destination: Destination, body: string): Promise<Sent> {
  const started = Date.now();
  const problem = await destinationUrlProblem(destination.url);
  if (problem) return { ok: false, status: null, error: problem, ms: 0 };
  const timestamp = String(Math.floor(Date.now() / 1000));
  try {
    const response = await fetch(destination.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Orbit-Experience-Destinations/1",
        "X-Orbit-Timestamp": timestamp,
        "X-Orbit-Signature": signature(destination.secret, timestamp, body),
      },
      body,
    });
    await response.body?.cancel(); // we only need the status
    const ok = response.status >= 200 && response.status < 300;
    const error = ok ? null : response.status >= 300 && response.status < 400 ? "redirects aren't followed; use the final address" : `answered ${response.status}`;
    return { ok, status: response.status, error, ms: Date.now() - started };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { ok: false, status: null, error: timedOut ? `no answer within ${TIMEOUT_MS / 1000} s` : "couldn't connect", ms: Date.now() - started };
  }
}

function envelope(type: "audience.changes" | "test", destination: Destination, changes: unknown[]): string {
  const space = currentSpace();
  return JSON.stringify({
    id: randomUUID(), type, sentAt: new Date().toISOString(),
    workspace: space.workspaceSlug, sandbox: space.sandbox, destination: destination.name, changes,
  });
}

async function record(destinationId: string, kind: "changes" | "test", count: number, sent: Sent): Promise<void> {
  await pool.query(
    `INSERT INTO destination_deliveries (destination_id, kind, changes, ok, http_status, error, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [destinationId, kind, count, sent.ok, sent.status, sent.error, sent.ms],
  );
}

// Sends the oldest waiting changes of one destination. Changes leave the
// queue only once the receiver says yes (2xx), so each is delivered at least
// once; each change carries its own id for the receiver to skip repeats.
async function deliverOne(destination: Destination, log: Log): Promise<boolean> {
  const rows = await pool.query<QueueRow>(
    `SELECT q.id, q.segment_id, s.name AS segment_name, q.person_id, q.change, q.changed_at,
            p.member_number AS customer_id, p.attributes
       FROM destination_queue q
       JOIN segments s ON s.id = q.segment_id
       LEFT JOIN profiles p ON p.person_id = q.person_id
      WHERE q.destination_id = $1
      ORDER BY q.id LIMIT ${BATCH}`,
    [destination.id],
  );
  if (!rows.rows.length) return false;
  const changes = rows.rows.map((r) => ({
    id: String(r.id),
    audience: { id: r.segment_id, name: r.segment_name },
    change: r.change,
    at: r.changed_at.toISOString(),
    person: {
      id: r.person_id,
      customerId: r.customer_id,
      // Only the attributes this destination asked for (data minimisation).
      attributes: Object.fromEntries(destination.attributes.filter((a) => r.attributes && a in r.attributes).map((a) => [a, r.attributes![a]])),
    },
  }));
  const sent = await post(destination, envelope("audience.changes", destination, changes));
  await record(destination.id, "changes", changes.length, sent);
  if (sent.ok) {
    await pool.query("DELETE FROM destination_queue WHERE destination_id = $1 AND id <= $2", [destination.id, rows.rows.at(-1)!.id]);
    await pool.query("UPDATE destinations SET failures = 0, next_attempt_at = NULL WHERE id = $1", [destination.id]);
    return rows.rows.length === BATCH; // more waiting: go again
  }
  // Wait 30 s, 1 min, 2 min ... up to an hour, then keep trying hourly.
  const wait = Math.min(FIRST_RETRY_S * 2 ** destination.failures, MAX_RETRY_S);
  await pool.query(
    "UPDATE destinations SET failures = failures + 1, next_attempt_at = now() + make_interval(secs => $2) WHERE id = $1",
    [destination.id, wait],
  );
  log.error(`destination ${destination.name}: ${sent.error}; trying again in ${wait} s`);
  return false;
}

async function deliverDue(log: Log): Promise<void> {
  const due = await pool.query<Destination>(
    `SELECT id, name, url, secret, attributes, failures FROM destinations
      WHERE active AND (next_attempt_at IS NULL OR next_attempt_at <= now())
        AND EXISTS (SELECT 1 FROM destination_queue q WHERE q.destination_id = destinations.id)`,
  );
  for (const destination of due.rows) {
    // A few batches per tick at most, so one busy destination can't hold the rest up.
    for (let round = 0; round < 5 && (await deliverOne(destination, log)); round++);
  }
}

// A delivery with no changes, to check the address and the signature.
export async function sendTest(destinationId: string): Promise<Sent | null> {
  const found = await pool.query<Destination>("SELECT id, name, url, secret, attributes, failures FROM destinations WHERE id = $1", [destinationId]);
  const destination = found.rows[0];
  if (!destination) return null;
  const sent = await post(destination, envelope("test", destination, []));
  await record(destination.id, "test", 0, sent);
  return sent;
}

let ticking = false;
export function startDestinationWorker(log: Log): void {
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    forEachSpace(log, "destinations", () => deliverDue(log)).finally(() => {
      ticking = false;
    });
  }, TICK_MS).unref();
}
