// One error handler for the whole server, so every failure has the same
// shape: { "error": { "code", "message" } }. Requests to /collect that we
// refuse are also stored in events_rejected, so broken tags are visible.

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { currentSpaceOrNull, pool } from "./db.ts";
import { authenticateSource } from "./schemas.ts";

const MAX_STORED_BODY = 4096;

type ErrorDescription = { status: number; code: string; message: string };

// Schema failures come with a list of problems. We pick a code from the first
// one, so a sender can tell "unknown type" from "bad payload" from "bad envelope".
function describeValidationError(error: FastifyError): ErrorDescription {
  const first = error.validation?.[0];
  let code = "INVALID_EVENT";
  if (first?.instancePath === "/type" && first.keyword === "enum") {
    code = "UNKNOWN_EVENT_TYPE";
  } else if (first?.instancePath.startsWith("/payload")) {
    code = "INVALID_PAYLOAD";
  }
  return { status: 400, code, message: error.message };
}

function describeError(error: FastifyError): ErrorDescription {
  if (error.validation) {
    return describeValidationError(error);
  }
  const status = error.statusCode ?? 500;
  if (status >= 400 && status < 500) {
    // Fastify's own client errors (wrong content type, body too large, ...)
    // keep their status and code, but in our shape.
    return { status, code: error.code ?? "BAD_REQUEST", message: error.message };
  }
  // Anything else is our fault. Never send internal details to the browser.
  return { status: 500, code: "INTERNAL_ERROR", message: "something went wrong" };
}

// The write key from the header, or from ?k= (batches sent with sendBeacon
// can't set headers).
export function writeKeyOf(request: FastifyRequest): string | undefined {
  const header = request.headers["x-orbit-key"];
  if (typeof header === "string" && header) return header;
  const k = (request.query as Record<string, unknown> | undefined)?.k;
  return typeof k === "string" && k ? k : undefined;
}

function sourceOf(request: FastifyRequest): string | null {
  const key = writeKeyOf(request);
  return key ? authenticateSource(key)?.id ?? null : null;
}

// raw: what to keep as the refused body; a batch keeps just the one event.
export async function recordRejection(
  request: FastifyRequest,
  code: string,
  message: string,
  raw?: string,
): Promise<void> {
  // Only a request whose write key named a workspace can be filed under it;
  // the rest are answered and logged, not stored.
  if (!currentSpaceOrNull()) {
    request.log.info({ code }, "rejected a request with no workspace");
    return;
  }
  try {
    await pool.query(
      "INSERT INTO events_rejected (reason_code, reason, raw_body, source_id) VALUES ($1, $2, $3, $4)",
      // Kept short: a rejected body is only for spotting broken tags, and it
      // may hold personal details we never meant to collect. The source (from
      // a valid write key) lets each site see its own refusals.
      [code, message, (raw ?? request.rawBody ?? "").slice(0, MAX_STORED_BODY), sourceOf(request)],
    );
  } catch (error) {
    // Failing to record a rejection must not change the answer the sender gets.
    request.log.error(error, "could not record rejected request");
  }
}

async function handleError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const { status, code, message } = describeError(error);
  if (status >= 500) {
    request.log.error(error, "request failed");
  } else {
    request.log.info({ code, message }, "request rejected");
    // routeOptions.url is the route pattern that matched, e.g. "/collect".
    if (request.routeOptions.url?.startsWith("/collect")) {
      await recordRejection(request, code, message);
    }
  }
  return reply.code(status).send({ error: { code, message } });
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(handleError);
}
