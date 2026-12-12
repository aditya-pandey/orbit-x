// Groups only. Orbit Experience measures how work feels for groups of
// people, never one person, and this is the place that enforces it: for
// every console API at once, so a new page can't forget.
//
//   1. Routes that list or open a person answer 403.
//   2. Any count of 1 to 9 people is blanked before it leaves the server,
//      together with the other numbers in the same row.
//   3. Live signals keep their shape for debugging but lose every id.
//
// Apps are not affected: they send events and ask for nudges with a write
// key. Erasing a person on request still works (a legal duty), without
// showing anything about them.
//
// Only the technical smoke-test workspace switches this off, from the command
// line (npm run workspace -- individual-access smoke on). There is no switch
// in the console.
//
// One deliberate exception (decided 11 December 2026): People, under
// /api/ex/people, opens one employee's profile for the few users a platform
// admin has given profile access (users.ts, mayOpenProfiles). Those routes
// check access themselves, know people only by pseudonym (identity.ts), and
// every request to them is written to the audit log (audit.ts). Every other
// page and API stays groups only.

import type { FastifyInstance } from "fastify";
import { currentSpaceOrNull } from "../db.ts";

export const MIN_PEOPLE = 10;
export const groupsOnly = () => currentSpaceOrNull()?.settings.features.individualAccess !== true;

const PERSON_ROUTES: { method: string; path: RegExp }[] = [
  { method: "GET", path: /^\/api\/people$/ },
  { method: "GET", path: /^\/api\/profiles(\/|$)/ },
  { method: "GET", path: /^\/api\/segments\/[^/]+\/members\.csv$/ },
];

// Field names that count people. A row with one of these between 1 and 9 is too small.
const PEOPLE_FIELDS = new Set(["people", "exposedPeople", "size", "converters", "peopleReached", "entered", "active", "completed", "converted", "exited", "stopped", "here", "leftHere", "convertedHere", "tookYes", "tookNo", "yesFinished", "noFinished", "endFinished", "totalPeople", "multiAppPeople", "buyers"]);
// Fields that name or trace one person.
const PERSON_FIELDS = new Set(["personId", "person_id", "memberNumber", "customerId", "visitorId", "visitorIds", "eventId", "taskRunId", "email"]);
// Events whose whole content is about who someone is.
const IDENTITY_EVENTS = new Set(["user.identified", "member.signed_in", "profile.updated"]);

const tooFew = (key: string, value: unknown) => PEOPLE_FIELDS.has(key) && typeof value === "number" && value > 0 && value < MIN_PEOPLE;

// Returns a copy with small groups blanked and ids removed.
export function groupsOnlyCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(groupsOnlyCopy);
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => !PERSON_FIELDS.has(key));
  const small = entries.some(([key, v]) => tooFew(key, v));
  const copy: Record<string, unknown> = {};
  for (const [key, v] of entries) {
    // Settings such as priority stay; every measured number in the row goes.
    copy[key] = small && typeof v === "number" && !SETTINGS.has(key) ? null : groupsOnlyCopy(v);
  }
  if (small) copy.tooSmall = true;
  return copy;
}
const SETTINGS = new Set(["priority", "maxImpressions7d", "percent", "days", "amount", "withinDays", "count", "stepIndex", "position"]);

const GUARDED = /^\/api\/(reports\/|segments|journeys|offers|summary)/;

export function registerGuard(app: FastifyInstance): void {
  app.addHook("preHandler", async (request, reply) => {
    if (!groupsOnly()) return;
    const path = request.url.split("?")[0] ?? "";
    const blocked = PERSON_ROUTES.some((r) => r.method === request.method && r.path.test(path))
      // With no app key, these two would tell a console user about one person.
      || ((path === "/api/decide" || path === "/api/experiment") && request.role !== null && (request.query as { preview?: string }).preview === undefined);
    if (blocked) {
      return reply.code(403).send({ error: { code: "GROUPS_ONLY", message: "orbit experience shows groups of 10 or more people, never one person" } });
    }
  });

  app.addHook("preSerialization", async (request, reply, payload) => {
    if (!groupsOnly() || reply.statusCode >= 400) return payload;
    const path = request.url.split("?")[0] ?? "";
    if (path === "/api/events") {
      const { events } = payload as { events: Record<string, unknown>[] };
      return {
        events: events.map((e) => ({
          id: e.id, type: e.type, sourceId: e.sourceId, isTest: e.isTest, likelyDuplicate: e.likelyDuplicate,
          // To the minute: enough to see data arriving, not to match it to a person.
          eventTime: minute(e.eventTime), ts: minute(e.ts),
          payload: IDENTITY_EVENTS.has(String(e.type)) ? {} : groupsOnlyCopy(e.payload),
        })),
      };
    }
    if (path === "/api/rejected") {
      // A refused request can hold anything, so its body stays on the server.
      const { rejected } = payload as { rejected: Record<string, unknown>[] };
      return { rejected: rejected.map(({ rawBody: _body, ...rest }) => rest) };
    }
    if (path === "/api/summary") {
      // Headline counts stand on their own, so only the small ones go blank.
      const people = new Set(["profiles", "members", "anonymous", "multiBrowser", "browsers"]);
      return Object.fromEntries(Object.entries(payload as Record<string, unknown>).map(([key, v]) => [key, people.has(key) && typeof v === "number" && v > 0 && v < MIN_PEOPLE ? null : v]));
    }
    if (!GUARDED.test(path)) return payload;
    const copy = groupsOnlyCopy(payload) as Record<string, unknown>;
    if (/^\/api\/segments\/[^/]+$/.test(path)) { copy.members = []; copy.recentExits = []; }
    if (/^\/api\/journeys\/[^/]+$/.test(path) && "tree" in copy) { copy.recentRuns = []; copy.activity = []; }
    return copy;
  });
}

function minute(value: unknown): string | null {
  if (!value) return null;
  const at = new Date(value as string);
  at.setSeconds(0, 0);
  return at.toISOString();
}
