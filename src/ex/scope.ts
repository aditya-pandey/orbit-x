// Scope: which dates and which people a page is asking about. Read from the
// address (?days=28&location=GGN-PLANT&shift=B, or ?from=2026-11-01&to=2026-11-30)
// and applied the same way by every report.
//
// Filters can be combined, so this is also where a combination that would
// point at a few people is caught (singlesOut).

import { FILTER_KEYS, type FilterKey } from "./score.ts";

// Anything counted per person and filtered by group: a task attempt
// (Instance) or a visit (traffic.ts).
export type Grouped = { person: string } & Record<FilterKey, string>;

export const DAY = 86_400_000;
export const PERIODS = [7, 28, 84];
export const LONGEST = Math.max(...PERIODS);

export type Filter = Partial<Record<FilterKey, string>>;
// end: the moment the period ends, or null for "up to now".
export type Scope = { days: number; end: number | null; filter: Filter };

export const keysOf = (filter: Filter) => FILTER_KEYS.filter((k) => filter[k] !== undefined);
export const matches = (filter: Filter) => {
  const keys = keysOf(filter);
  return (r: Grouped) => keys.every((k) => r[k] === filter[k]);
};
export const scopeKey = (s: Scope) => `${s.days}|${s.end ?? "now"}|${keysOf(s.filter).map((k) => `${k}=${s.filter[k]}`).join("&")}`;

const peopleIn = (rows: Grouped[]) => new Set(rows.map((r) => r.person));

// True when the filtered group has fewer than `least` people, or when taking
// one filter away adds only 1 to `least` - 1 more. In that case comparing the
// two views would describe those few people.
export function singlesOut(rows: Grouped[], filter: Filter, least: number): boolean {
  const mine = peopleIn(rows.filter(matches(filter)));
  if (mine.size < least) return true;
  return keysOf(filter).some((key) => {
    const { [key]: _gone, ...rest } = filter;
    let extra = 0;
    for (const person of peopleIn(rows.filter(matches(rest)))) if (!mine.has(person)) extra += 1;
    return extra > 0 && extra < least;
  });
}

// Midnight at the start of a calendar day, in the workspace's own time zone.
export function startOfDay(day: string, timeZone: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const shown = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(utc).map((p) => [p.type, p.value]));
  const offset = Date.parse(`${shown.year}-${shown.month}-${shown.day}T${shown.hour}:${shown.minute}:00Z`) - utc;
  return utc - offset;
}

type Query = Record<string, string | undefined>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// The scope in a request, or what is wrong with it.
export function readScope(query: Query, timeZone: string, now = Date.now()): Scope | { problem: string; code: string } {
  const bad = (code: string, problem: string) => ({ code, problem });
  const filter: Filter = {};
  // ?by=location&value=X is the older way to ask for one filter.
  const asked: [string, string | undefined][] = query.by || query.value ? [[query.by ?? "", query.value]] : [];
  for (const key of FILTER_KEYS) if (query[key] !== undefined) asked.push([key, query[key]]);
  for (const [key, value] of asked) {
    if (!FILTER_KEYS.includes(key as FilterKey) || !/^[\w .&-]{1,60}$/.test(value ?? "")) return bad("INVALID_GROUP", `filter by ${FILTER_KEYS.join(", ")}, each with one value`);
    filter[key as FilterKey] = value!;
  }
  if (query.from === undefined && query.to === undefined) {
    const days = query.days === undefined ? 28 : Number(query.days);
    return PERIODS.includes(days) ? { days, end: null, filter } : bad("INVALID_DAYS", `days must be ${PERIODS.join(", ")}, or give from and to`);
  }
  if (!DATE.test(query.from ?? "") || !DATE.test(query.to ?? "") || Number.isNaN(Date.parse(query.from!)) || Number.isNaN(Date.parse(query.to!))) return bad("INVALID_DATES", "from and to must both be dates, like 2026-11-30");
  const days = Math.round((Date.parse(query.to!) - Date.parse(query.from!)) / DAY) + 1;
  const start = startOfDay(query.from!, timeZone);
  if (days < 7 || days > LONGEST) return bad("INVALID_DATES", `choose between 7 and ${LONGEST} days`);
  if (start > now || Date.parse(query.to!) > now + DAY) return bad("INVALID_DATES", "those dates are in the future");
  if (start < now - (LONGEST + 1) * DAY) return bad("INVALID_DATES", `dates can go back ${LONGEST} days`);
  const end = start + days * DAY;
  return { days, end: end >= now ? null : end, filter };
}
