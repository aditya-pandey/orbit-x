// Traffic: who opens the apps, how often, and which screens. The same words
// as Adobe Analytics and Google Analytics: a view is one screen opened, and a
// visit is one sitting, ending after 30 quiet minutes.
//
// Groups only, like the rest of src/ex: the page is hidden below kMin people,
// and any screen, app, group, day or hour with fewer than kMin people is sent
// as null or folded into "other", never as a small count.

import { currentSpace, pool } from "../db.ts";
import { EVENT_IS_TEST } from "../traffic.ts";
import { liveMethod } from "./method.ts";
import { choices, isSynthetic, publicMethod, within } from "./report.ts";
import { clock, daysIn, hideSmall } from "./insight.ts";
import { DAY, keysOf, LONGEST, matches, singlesOut, type Grouped, type Scope } from "./scope.ts";

// One visit: who, when, on which app, and the screens in the order opened.
export type Visit = Grouped & { at: number; ms: number; screens: string[] };

const CHANNELS = ["web", "mobile", "kiosk"] as const;
// Two of the longest periods, as the other reports keep.
const LOADED_DAYS = LONGEST * 2;
const KEEP_MS = 30_000;
const TOP_SCREENS = 15;

// A screen's path without its query or #part; a web page's path without its host.
const VISITS_SQL = `
  WITH v AS (
    SELECT COALESCE(p.member_number, e.visitor_id::text) AS person, e.source_id, e.event_time,
           CASE WHEN e.type = 'screen.viewed'
                THEN COALESCE(NULLIF(split_part(split_part(e.payload->>'screen', '?', 1), '#', 1), ''), '/')
                ELSE COALESCE(NULLIF(split_part(split_part(regexp_replace(e.payload->>'url', '^[a-zA-Z]+://[^/]+', ''), '?', 1), '#', 1), ''), '/')
           END AS screen
    FROM events e JOIN event_people p ON p.event_row_id = e.id
    WHERE e.type IN ('screen.viewed', 'page.viewed')
      AND e.event_time >= now() - make_interval(days => $1)
      AND (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
      AND NOT ${EVENT_IS_TEST}
  ),
  marked AS (
    SELECT *, CASE WHEN lag(event_time) OVER w IS NULL OR event_time - lag(event_time) OVER w > interval '30 minutes' THEN 1 ELSE 0 END AS starts
    FROM v WINDOW w AS (PARTITION BY person, source_id ORDER BY event_time)
  ),
  numbered AS (
    SELECT *, sum(starts) OVER (PARTITION BY person, source_id ORDER BY event_time ROWS UNBOUNDED PRECEDING) AS visit FROM marked
  ),
  visits AS (
    SELECT person, source_id, min(event_time) AS started, max(event_time) AS ended, array_agg(screen ORDER BY event_time) AS screens
    FROM numbered GROUP BY person, source_id, visit
  )
  SELECT x.person, extract(epoch FROM x.started)::float8 * 1000 AS at,
         extract(epoch FROM x.ended - x.started)::float8 * 1000 AS ms, x.screens,
         CASE WHEN s.kind = 'server' THEN 'unknown' WHEN s.id LIKE '%kiosk%' THEN 'kiosk' ELSE COALESCE(s.kind, 'unknown') END AS channel,
         COALESCE(pr.attributes->>'locationId', 'unknown') AS location,
         COALESCE(pr.attributes->>'persona', 'unknown')    AS persona,
         COALESCE(pr.attributes->>'shiftCode', 'unknown')  AS shift,
         COALESCE(pr.attributes->>'grade', 'unknown')      AS grade,
         COALESCE(pr.attributes->>'language', 'unknown')   AS language
  FROM visits x
  LEFT JOIN profiles pr ON pr.person_id = x.person
  LEFT JOIN sources s ON s.id = x.source_id`;

// One sandbox's recent visits, kept for a few seconds: the page asks once per
// filter change, and signals keep arriving.
const kept = new Map<string, { at: number; rows: Visit[] }>();
async function loadVisits(): Promise<Visit[]> {
  const { schema } = currentSpace();
  const hit = kept.get(schema);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.rows;
  const { rows } = await pool.query<Visit>(VISITS_SQL, [LOADED_DAYS]);
  kept.set(schema, { at: Date.now(), rows });
  return rows;
}

const peopleOf = (list: Visit[]) => new Set(list.map((v) => v.person));
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

// Counts per value of one group (worker type, location), small ones blanked.
function byGroup(rows: Visit[], by: "persona" | "location", least: number) {
  const people = new Map<string, Set<string>>(), visits = new Map<string, number>();
  for (const v of rows) {
    if (v[by] === "unknown") continue;
    (people.get(v[by]) ?? people.set(v[by], new Set()).get(v[by])!).add(v.person);
    visits.set(v[by], (visits.get(v[by]) ?? 0) + 1);
  }
  return hideSmall([...people].map(([value, set]) => ({ value, people: set.size, visits: visits.get(value)! })), least)
    .map((g) => (g.people === null ? { ...g, visits: null } : g))
    .sort((a, b) => (b.people ?? -1) - (a.people ?? -1));
}

export async function trafficReport(scope: Scope) {
  const method = await liveMethod();
  if (!method) return null;
  const least = method.kMin;
  const read = clock(currentSpace().settings.timeZone);
  const { days, end, filter } = scope;
  const to = end ?? Date.now();
  const everyone = within(await loadVisits(), to - days * DAY, end ?? Infinity);
  const rows = everyone.filter(matches(filter));
  const base = {
    days, synthetic: isSynthetic(), method: publicMethod(method), choices: choices(everyone, method),
    // How far an empty page is from showing; only without filters, where it can't point at anyone.
    peopleSoFar: keysOf(filter).length ? null : peopleOf(everyone).size,
  };
  if (everyone.length && singlesOut(everyone, filter, least)) return { ...base, hidden: true as const };
  const open = (list: Visit[]) => peopleOf(list).size >= least;

  // People who came back: a visit on two or more days.
  const daysOf = new Map<string, Set<string>>();
  const byDay = new Map<string, Visit[]>(), bySlot = new Map<string, Visit[]>();
  const put = (map: Map<string, Visit[]>, key: string, v: Visit) => { const l = map.get(key); if (l) l.push(v); else map.set(key, [v]); };
  for (const v of rows) {
    const at = read(v.at);
    (daysOf.get(v.person) ?? daysOf.set(v.person, new Set()).get(v.person)!).add(at.day);
    put(byDay, at.day, v);
    put(bySlot, `${at.weekday}|${at.hour}`, v);
  }
  const people = peopleOf(rows).size;
  const views = rows.reduce((n, v) => n + v.screens.length, 0);

  // Each screen: views, people, and how often a visit starts or ends there.
  const screens = new Map<string, { views: number; people: Set<string>; entries: number; exits: number }>();
  for (const v of rows) {
    v.screens.forEach((name, i) => {
      const s = screens.get(name) ?? screens.set(name, { views: 0, people: new Set(), entries: 0, exits: 0 }).get(name)!;
      s.views += 1;
      s.people.add(v.person);
      if (i === 0) s.entries += 1;
      if (i === v.screens.length - 1) s.exits += 1;
    });
  }
  const ranked = [...screens].sort((a, b) => b[1].views - a[1].views || a[0].localeCompare(b[0]));
  const shown = ranked.filter(([, s]) => s.people.size >= least).slice(0, TOP_SCREENS);
  const rest = ranked.filter((r) => !shown.includes(r));
  const restPeople = new Set(rest.flatMap(([, s]) => [...s.people]));

  // Each app, with the small ones (and, if need be, the next smallest) blanked.
  const apps = hideSmall(CHANNELS.map((channel) => {
    const list = rows.filter((v) => v.channel === channel);
    return { channel, people: peopleOf(list).size, visits: list.length, views: list.reduce((n, v) => n + v.screens.length, 0) };
  }).filter((a) => a.visits > 0), least).map((a) => (a.people === null ? { ...a, visits: null, views: null } : a));

  return {
    ...base, hidden: false as const,
    people, visits: rows.length, views,
    returning: people ? [...daysOf.values()].filter((d) => d.size > 1).length / people : null,
    visitMinutes: median(rows.map((v) => v.ms / 60_000)),
    // Views a day on each app. Null: too few people that day, or on that app.
    daily: daysIn(days, read, end ? end - 1 : undefined).map((day) => {
      const list = byDay.get(day) ?? [];
      const show = !list.length || open(list);
      return { day, ...Object.fromEntries(CHANNELS.map((c) => {
        const mine = list.filter((v) => v.channel === c);
        return [c, !show || (mine.length && !open(mine)) ? null : mine.reduce((n, v) => n + v.screens.length, 0)];
      })) };
    }),
    // Visits by weekday and hour. Null means too few people to show.
    week: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => {
      const list = bySlot.get(`${d}|${h}`) ?? [];
      return !list.length ? 0 : open(list) ? list.length : null;
    })),
    screens: shown.map(([screen, s]) => ({ screen, views: s.views, people: s.people.size, entries: s.entries, exits: s.exits })),
    // Screens left out: too few people each, or past the top ones. Their views
    // are shown only when together they cover enough people.
    otherScreens: rest.length ? { screens: rest.length, views: restPeople.size >= least ? rest.reduce((n, [, s]) => n + s.views, 0) : null } : null,
    apps,
    persona: byGroup(rows, "persona", least),
    location: byGroup(rows, "location", least),
  };
}
