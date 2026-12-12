// POST /collect (one web/mobile event), POST /collect/batch (up to 50, what
// the web SDK sends) and POST /collect/server (server-to-server).
// Validates source write key, looks up dynamic schema in event_schemas, checks
// payload with Ajv, stores once per eventId, and triggers event journeys.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { currentSpace, currentSpaceOrNull, pool } from "../db.ts";
import { recordRejection, writeKeyOf } from "../errors.ts";
import { InvalidJsonError } from "../json-parser.ts";
import { triggerEventJourneys } from "../journeys.ts";
import { scheduleProfileRefresh } from "../profiles.ts";
import { pseudonym, withPseudonyms } from "../identity.ts";
import { authenticateSource, batchEventProblem, batchSchema, eventEnvelopeSchema, getSchema, serverEventSchema, validatePayload, type CollectedEvent } from "../schemas.ts";

type StoredEvent = { id: string; event_time: Date };

type ServerEvent = {
  eventId: string;
  customerId: string;
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
};

const INSERT_EVENT_SQL = `
  INSERT INTO events (event_id, visitor_id, customer_id, type, payload, client_ts, sent_at, event_time, source_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $6::timestamptz + (now() - $7::timestamptz), $8)
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id, event_time`;

const FIND_EVENT_SQL = "SELECT id, event_time FROM events WHERE event_id = $1";

// Whether this workspace accepts test events (smoke tests); off for real ones.
const allowTestTraffic = () => currentSpace().settings.allowTestTraffic;

function isTestTraffic(type: string, customerOrPayload: string | Record<string, unknown>): boolean {
  if (type === "smoke.test") return true;
  if (typeof customerOrPayload === "string") return customerOrPayload.startsWith("TEST-") || customerOrPayload.startsWith("PF-9");
  const id = customerOrPayload.memberNumber ?? customerOrPayload.customerId;
  return typeof id === "string" && (id.startsWith("TEST-") || id.startsWith("PF-9"));
}

async function findEvent(eventId: string): Promise<StoredEvent | undefined> {
  const result = await pool.query<StoredEvent>(FIND_EVENT_SQL, [eventId]);
  return result.rows[0];
}

async function reject(request: FastifyRequest, reply: FastifyReply, status: number, code: string, message: string) {
  await recordRejection(request, code, message);
  return reply.code(status).send({ error: { code, message } });
}

type Outcome = { status: number; body: Record<string, unknown> };
type Source = NonNullable<ReturnType<typeof authenticateSource>>;
const refused = (status: number, code: string, message: string): Outcome => ({ status, body: { error: { code, message } } });

// The checks and the store for one web or app event, shared by /collect and
// /collect/batch so both follow exactly the same rules. raw is what a
// refusal keeps (for a batch, just this event).
async function storeWebEvent(request: FastifyRequest, source: Source, event: CollectedEvent, raw?: string): Promise<Outcome> {
  const refuse = async (status: number, code: string, message: string) => {
    await recordRejection(request, code, message, raw);
    return refused(status, code, message);
  };
  const registered = getSchema(event.type);
  if (!registered) return refuse(400, "UNKNOWN_EVENT_TYPE", `unknown event type: ${event.type}`);
  if (registered.sourceKind !== "any" && registered.sourceKind !== source.kind) {
    return refuse(403, "SOURCE_KIND_MISMATCH", `${event.type} requires a ${registered.sourceKind} source`);
  }
  const payloadCheck = validatePayload(registered, event.payload);
  if (!payloadCheck.ok) return refuse(400, "INVALID_PAYLOAD", payloadCheck.message);

  const isTest = isTestTraffic(event.type, event.payload);
  if (!allowTestTraffic() && isTest) return refused(400, "TEST_TRAFFIC_BLOCKED", "test events are not accepted on this server");

  try {
    const result = await pool.query<StoredEvent>(INSERT_EVENT_SQL, [
      // The employee ID becomes a pseudonym before it is stored (identity.ts).
      event.eventId, event.visitorId, null, event.type, withPseudonyms(event.payload), event.timestamp, event.sentAt, source.id,
    ]);
    const inserted = result.rows[0];
    if (inserted) {
      scheduleProfileRefresh(request.log);
      void triggerEventJourneys(event.eventId, event.type, event.visitorId, isTest, request.log, inserted.event_time).catch(() => {});
      return { status: 201, body: { id: inserted.id, eventId: event.eventId, eventTime: inserted.event_time.toISOString(), duplicate: false, sourceId: source.id } };
    }
    const existing = await findEvent(event.eventId);
    return { status: 200, body: { id: existing?.id, eventId: event.eventId, eventTime: existing?.event_time.toISOString(), duplicate: true, sourceId: source.id } };
  } catch (error) {
    request.log.error(error, "failed to insert event");
    return refused(500, "STORE_FAILED", "could not store event");
  }
}

type Batch = { sentAt: string; sdk?: string; events: unknown[] };

export async function collectRoutes(app: FastifyInstance): Promise<void> {
  // navigator.sendBeacon (used while a page closes) can't set headers, and a
  // text/plain POST needs no CORS preflight. So /collect/batch also accepts
  // its JSON as text/plain. Only that route: the parser refuses it elsewhere.
  app.addContentTypeParser("text/plain", { parseAs: "string" }, (request, body, done) => {
    if (request.routeOptions.url !== "/collect/batch") {
      done(Object.assign(new Error("text/plain is only accepted by /collect/batch"), { statusCode: 415, code: "UNSUPPORTED_MEDIA_TYPE" }), undefined);
      return;
    }
    const raw = typeof body === "string" ? body : body.toString("utf8");
    request.rawBody = raw;
    try {
      done(null, JSON.parse(raw));
    } catch (error) {
      done(new InvalidJsonError(`body is not valid JSON: ${(error as Error).message}`), undefined);
    }
  });

  app.post<{ Body: CollectedEvent }>(
    "/collect",
    { schema: { body: eventEnvelopeSchema }, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      // The write key picked this request's workspace (space-routing.ts); no
      // key, or one nobody knows, means no workspace to store it in.
      const source = currentSpaceOrNull() ? authenticateSource(writeKeyOf(request)) : null;
      if (!source) {
        return reject(request, reply, 401, "INVALID_SOURCE_KEY", "missing or invalid X-Orbit-Key");
      }
      const outcome = await storeWebEvent(request, source, request.body);
      return reply.code(outcome.status).send(outcome.body);
    },
  );

  // Several events in one request (the web SDK sends these). Each event gets
  // its own answer, in order: 201 stored, 200 already stored, 4xx refused
  // (don't resend), 5xx not stored (send again later).
  app.post<{ Body: Batch }>(
    "/collect/batch",
    { schema: { body: batchSchema }, bodyLimit: 64 * 1024 },
    async (request, reply) => {
      const source = currentSpaceOrNull() ? authenticateSource(writeKeyOf(request)) : null;
      if (!source) {
        return reject(request, reply, 401, "INVALID_SOURCE_KEY", "missing or invalid write key (X-Orbit-Key or ?k=)");
      }
      const { sentAt, events } = request.body;
      const results: Record<string, unknown>[] = [];
      const counts = { stored: 0, duplicates: 0, refused: 0, failed: 0 };
      // One at a time, in order, so journeys see events in the order they happened.
      for (const item of events) {
        const raw = JSON.stringify(item);
        const eventId = typeof (item as { eventId?: unknown }).eventId === "string" ? (item as { eventId: string }).eventId : null;
        let outcome: Outcome;
        if (raw.length > 16 * 1024) {
          outcome = refused(413, "EVENT_TOO_LARGE", "each event must be under 16 KB");
          await recordRejection(request, "EVENT_TOO_LARGE", "each event must be under 16 KB", raw);
        } else {
          const problem = batchEventProblem(item);
          if (problem) {
            outcome = refused(400, "INVALID_EVENT", problem);
            await recordRejection(request, "INVALID_EVENT", problem, raw);
          } else {
            outcome = await storeWebEvent(request, source, { ...(item as Omit<CollectedEvent, "sentAt">), sentAt }, raw);
          }
        }
        if (outcome.status === 201) counts.stored += 1;
        else if (outcome.status === 200) counts.duplicates += 1;
        else if (outcome.status >= 500) counts.failed += 1;
        else counts.refused += 1;
        const error = outcome.body.error as { code: string; message: string } | undefined;
        results.push(error ? { eventId, status: outcome.status, code: error.code, message: error.message } : { eventId, status: outcome.status });
      }
      return reply.code(200).send({ ...counts, results, sourceId: source.id });
    },
  );

  // F3: Server-to-server collection. Requires a `server` write key and attaches
  // directly to customerId without needing a browser visitorId.
  app.post<{ Body: ServerEvent }>(
    "/collect/server",
    { schema: { body: serverEventSchema }, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const source = currentSpaceOrNull() ? authenticateSource(writeKeyOf(request)) : null;
      if (!source || source.kind !== "server") {
        return reject(request, reply, 401, "INVALID_SOURCE_KEY", "POST /collect/server requires a server-kind X-Orbit-Key");
      }

      const event = request.body;
      const registered = getSchema(event.type);
      if (!registered) {
        return reject(request, reply, 400, "UNKNOWN_EVENT_TYPE", `unknown event type: ${event.type}`);
      }
      if (registered.sourceKind !== "any" && registered.sourceKind !== "server") {
        return reject(request, reply, 403, "SOURCE_KIND_MISMATCH", `${event.type} requires a ${registered.sourceKind} source`);
      }

      const payloadCheck = validatePayload(registered, event.payload);
      if (!payloadCheck.ok) {
        return reject(request, reply, 400, "INVALID_PAYLOAD", payloadCheck.message);
      }

      const isTest = isTestTraffic(event.type, event.customerId);
      if (!allowTestTraffic() && isTest) {
        return reply.code(400).send({ error: { code: "TEST_TRAFFIC_BLOCKED", message: "test events are not accepted on this server" } });
      }

      // The employee ID becomes a pseudonym before it is stored (identity.ts).
      const person = pseudonym(event.customerId);
      try {
        const result = await pool.query<StoredEvent>(INSERT_EVENT_SQL, [
          event.eventId, null, person, event.type, withPseudonyms(event.payload), event.timestamp, event.timestamp, source.id,
        ]);
        const inserted = result.rows[0];
        if (inserted) {
          scheduleProfileRefresh(request.log);
          await triggerEventJourneys(event.eventId, event.type, person, isTest, request.log, inserted.event_time).catch((err) => {
            request.log.error(err, "event-triggered journey failed");
          });
          return reply.code(201).send({
            id: inserted.id,
            eventId: event.eventId,
            eventTime: inserted.event_time.toISOString(),
            duplicate: false,
            sourceId: source.id,
          });
        }
        const existing = await findEvent(event.eventId);
        return reply.code(200).send({
          id: existing?.id,
          eventId: event.eventId,
          eventTime: existing?.event_time.toISOString(),
          duplicate: true,
          sourceId: source.id,
        });
      } catch (error) {
        request.log.error(error, "failed to insert server event");
        return reply.code(500).send({ error: { code: "STORE_FAILED", message: "could not store event" } });
      }
    },
  );
}
