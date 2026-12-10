// Replaces Fastify's JSON body parser with one that also keeps the raw text.
// We need the raw text so a rejected request can be stored exactly as it
// arrived, even when it isn't valid JSON (which is when it matters most).

import type { FastifyInstance } from "fastify";

// Teach TypeScript that every request may carry the raw body we saved.
declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

// An error our error handler recognises as "the body was not valid JSON".
export class InvalidJsonError extends Error {
  readonly statusCode = 400;
  readonly code = "INVALID_JSON";
}

export function registerJsonParser(app: FastifyInstance): void {
  // Fastify's own parser, with its protection against "__proto__" tricks.
  // We reuse it rather than calling JSON.parse ourselves.
  const defaultParser = app.getDefaultJsonParser("error", "error");

  // Only one parser may own a content type, so remove the built-in one first.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    const rawBody = typeof body === "string" ? body : body.toString("utf8");
    request.rawBody = rawBody;
    defaultParser(request, rawBody, (error, parsed) => {
      if (error) {
        // Re-label any parse failure with our own code, so every malformed
        // body gets the same answer whatever went wrong inside the parser.
        done(new InvalidJsonError(`body is not valid JSON: ${error.message}`), undefined);
        return;
      }
      done(null, parsed);
    });
  });
}
