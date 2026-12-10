// Privacy duties that need deleting data: forgetting one person on request,
// and deleting events older than the retention period.
//
// The event log is append-only everywhere else. These are the two
// deliberate, logged exceptions, because privacy law (GDPR, India's DPDP
// Act and others) requires them. Adobe has the same: Privacy Service
// deletion requests and dataset expiration.

import { currentSpace, pool } from "./db.ts";
import { forEachSpace } from "./spaces.ts";
import { rebuildNow } from "./profiles.ts";

type Log = { info: (message: string) => void; error: (message: string) => void };

// ---------- Forget a person ----------

export type Forgotten = { eventsDeleted: number; browsers: number };

// Deletes everything we hold about one person: every event the identity
// rule gives to them (so a shared browser's other user keeps their events),
// their audience memberships and journey runs (which removes their journey
// offers and history too). The deletion log keeps only when and how much.
export async function forgetPerson(personId: string, visitorIds: string[], log: Log): Promise<Forgotten> {
  const personIds = [personId, ...visitorIds];
  const client = await pool.connect();
  let eventsDeleted = 0;
  try {
    await client.query("BEGIN");
    const deleted = await client.query(
      `DELETE FROM events WHERE id IN (
         SELECT e.id FROM events e JOIN event_people p ON p.event_row_id = e.id
          WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
            AND COALESCE(p.member_number, e.visitor_id::text) = $1)`,
      [personId],
    );
    eventsDeleted = deleted.rowCount ?? 0;
    await client.query("DELETE FROM segment_members WHERE person_id = ANY ($1)", [personIds]);
    await client.query("DELETE FROM journey_offers WHERE person_id = ANY ($1)", [personIds]);
    await client.query("DELETE FROM journey_runs WHERE person_id = ANY ($1)", [personIds]);
    await client.query(
      "INSERT INTO deletion_log (reason, events_deleted, browsers) VALUES ('person request', $1, $2)",
      [eventsDeleted, visitorIds.length],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  // Rebuild now, so the saved profile is gone before we answer.
  await rebuildNow(log);
  log.info(`privacy: forgot a person (${eventsDeleted} events, ${visitorIds.length} browsers)`);
  return { eventsDeleted, browsers: visitorIds.length };
}

// ---------- Retention ----------

// Each workspace sets how long it keeps events (395 days, 13 months, by
// default: a year-on-year comparison still works and nothing is kept for
// ever). Rejected requests hold raw bodies, so they go sooner.
const REJECTED_RETENTION_DAYS = 30;
const EVERY_MS = 6 * 3_600_000;

// Deletes the current sandbox's expired events (call inside a space).
export async function deleteExpired(log: Log): Promise<number> {
  const days = currentSpace().settings.retentionDays;
  const events = await pool.query("DELETE FROM events WHERE ts < now() - make_interval(days => $1)", [days]);
  const rejected = await pool.query("DELETE FROM events_rejected WHERE received_at < now() - make_interval(days => $1)", [REJECTED_RETENTION_DAYS]);
  const removed = events.rowCount ?? 0;
  if (removed || rejected.rowCount) {
    await pool.query(
      "INSERT INTO deletion_log (reason, events_deleted, browsers) VALUES ('retention', $1, 0)",
      [removed],
    );
    log.info(`retention: deleted ${removed} events and ${rejected.rowCount} rejected requests`);
    if (removed) await rebuildNow(log);
  }
  return removed;
}

export function startRetention(log: Log): void {
  const run = () => forEachSpace(log, "retention", () => deleteExpired(log));
  setTimeout(run, 60_000); // a minute after start, then every 6 hours
  setInterval(run, EVERY_MS);
}
