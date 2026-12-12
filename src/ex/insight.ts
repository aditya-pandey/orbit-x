// The answers behind Pulse, Profiles, Graph and Signals. The same rule as the
// rest of src/ex: groups only. A number about fewer than kMin people is sent
// as null (or added to "hidden"), never as a small count.

import { currentSpace, pool } from "../db.ts";
import { FILTER_KEYS, firstTimeRight, type Instance } from "./score.ts";
import { answer, choices, isSynthetic, metricsOf, publicMethod, scoreAll, within } from "./report.ts";
import { DAY, matches, scopeKey, singlesOut, type Scope } from "./scope.ts";
import { liveMethod } from "./method.ts";

const CHANNELS = ["web", "mobile", "kiosk"] as const;
const peopleIn = (rows: Instance[]) => new Set(rows.map((r) => r.person)).size;

// Splits a moment into the workspace's own day, weekday (Monday = 0) and hour.
export function clock(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  return (at: number) => {
    const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, x.value]));
    const day = `${p.year}-${p.month}-${p.day}`;
    return { day, weekday: (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, hour: Number(p.hour) };
  };
}
// Every calendar day in the period, so a quiet day shows as a gap, not a join.
export function daysIn(days: number, read: ReturnType<typeof clock>, now = Date.now()): string[] {
  return [...new Set(Array.from({ length: days }, (_, i) => read(now - (days - 1 - i) * DAY).day))];
}

// Blanks counts under `least`. If what was blanked could still be worked out
// by subtracting the rest from the total, the next smallest goes too.
export function hideSmall<T extends { people: number }>(list: T[], least: number): (Omit<T, "people"> & { people: number | null })[] {
  const order = [...list].filter((x) => x.people > 0).sort((a, b) => a.people - b.people);
  const hidden = new Set(order.filter((x) => x.people < least));
  for (const x of order) {
    const gone = [...hidden].reduce((n, h) => n + h.people, 0);
    if (gone === 0 || gone >= least) break;
    hidden.add(x);
  }
  return list.map((x) => ({ ...x, people: hidden.has(x) ? null : x.people }));
}

// ---------- Pulse: when and where work happens ----------

export function pulseReport(scope: Scope) {
  const read = clock(currentSpace().settings.timeZone);
  return answer(`pulse|${scopeKey(scope)}`, (all, method) => {
    const { days, end, filter } = scope;
    const to = end ?? Date.now();
    const everyone = within(all, to - days * DAY, end ?? Infinity);
    const rows = everyone.filter(matches(filter));
    const base = { days, synthetic: isSynthetic(), method: publicMethod(method), choices: choices(everyone, method) };
    if (everyone.length && singlesOut(everyone, filter, method.kMin)) return { ...base, hidden: true as const };
    const open = (list: Instance[]) => peopleIn(list) >= method.kMin;

    const byDay = new Map<string, Instance[]>(), bySlot = new Map<string, Instance[]>();
    const put = (map: Map<string, Instance[]>, key: string, r: Instance) => { const l = map.get(key); if (l) l.push(r); else map.set(key, [r]); };
    for (const r of rows) {
      const at = read(r.at);
      put(byDay, at.day, r);
      put(bySlot, `${at.weekday}|${at.hour}`, r);
    }
    return {
      ...base, hidden: false as const, runs: rows.length, people: peopleIn(rows),
      daily: daysIn(days, read, end ? end - 1 : undefined).map((day) => {
        const list = byDay.get(day) ?? [];
        const show = !list.length || open(list);
        return { day, ...Object.fromEntries(CHANNELS.map((c) => {
          const mine = list.filter((r) => r.channel === c);
          return [c, !show || (mine.length && !open(mine)) ? null : mine.length];
        })) };
      }),
      // Attempts by weekday and hour. Null means too few people to show.
      week: Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => {
        const list = bySlot.get(`${d}|${h}`) ?? [];
        return !list.length ? 0 : open(list) ? list.length : null;
      })),
      tasks: method.journeys.flatMap((j) => j.transactions.map((t) => {
        const list = rows.filter((r) => r.task === t.task);
        if (!list.length || !open(list)) return { task: t.task, name: t.name, journey: j.name, journeyId: j.id, runs: null };
        const { minutes, satisfaction } = metricsOf(list, method);
        const finished = list.filter((r) => r.completed).length;
        return {
          task: t.task, name: t.name, journey: j.name, journeyId: j.id, runs: list.length,
          finished, rightFirstTime: list.filter(firstTimeRight).length,
          minutes: minutes && { value: minutes.value, target: t.minutes[0] }, satisfaction: satisfaction?.value ?? null,
        };
      })).filter((t) => t.runs !== null).sort((a, b) => b.runs! - a.runs!),
    };
  });
}

// ---------- Profiles: who the workforce is, and how each group fares ----------

const TRAITS = [["persona", "persona"], ["locationId", "location"], ["shiftCode", "shift"], ["grade", "grade"], ["language", "language"]] as const;

export async function profilesReport(scope: Scope) {
  const { days, end } = scope;
  const method = await liveMethod();
  if (!method) return null;
  const { rows: counted } = await pool.query<{ trait: string; value: string; people: number }>(
    `SELECT a.key AS trait, a.value, count(*)::int AS people
       FROM profiles p CROSS JOIN LATERAL jsonb_each_text(p.attributes) a
      WHERE a.key = ANY ($1) AND COALESCE(p.member_number, '') NOT LIKE 'TEST-%'
      GROUP BY 1, 2 ORDER BY 3 DESC, 2`, [TRAITS.map(([key]) => key)]);
  const { rows: [total] } = await pool.query<{ people: number }>("SELECT count(*)::int AS people FROM profiles WHERE COALESCE(member_number, '') NOT LIKE 'TEST-%'");
  const scores = await answer(`profiles|${scopeKey({ ...scope, filter: {} })}`, (all) => {
    const rows = within(all, (end ?? Date.now()) - days * DAY, end ?? Infinity);
    const score = (list: Instance[]) => {
      const s = scoreAll(list, method, { resamples: 0, inclusion: false });
      return { index: s.index.score, journeys: Object.fromEntries(s.journeys.filter((j) => j.score !== null).map((j) => [j.journey.id, j.score])) };
    };
    return {
      everyone: score(rows),
      groups: FILTER_KEYS.flatMap((by) => choices(rows, method).find((c) => c.by === by)!.values.map((value) => {
        const list = rows.filter((r) => r[by] === value);
        return { by, value, people: peopleIn(list), ...score(list) };
      })),
    };
  });
  const people = total?.people ?? 0;
  return {
    days, synthetic: isSynthetic(), method: publicMethod(method), people: people >= method.kMin ? people : null,
    traits: TRAITS.map(([key, name]) => {
      const list = hideSmall(counted.filter((c) => c.trait === key), method.kMin);
      return { name, values: list.filter((c) => c.people !== null).map(({ value, people: n }) => ({ value, people: n })), hidden: list.filter((c) => c.people === null).length };
    }),
    journeys: method.journeys.filter((j) => scores!.everyone.journeys[j.id] !== undefined).map((j) => ({ id: j.id, name: j.name })),
    ...scores!,
  };
}

// ---------- Graph: the same people across apps ----------

export async function graphReport({ days }: Scope) {
  const method = await liveMethod();
  if (!method) return null;
  const { rows } = await pool.query<{ apps: string[]; people: number }>(
    `WITH used AS (
       SELECT p.person_id, array_agg(DISTINCT e.source_id ORDER BY e.source_id) AS apps
         FROM analytics_events e JOIN profiles p ON p.person_id = e.person_id
         JOIN sources s ON s.id = e.source_id AND s.kind <> 'server'
        WHERE NOT e.is_test AND e.event_time >= now() - make_interval(days => $1)
        GROUP BY 1)
     SELECT apps, count(*)::int AS people FROM used GROUP BY 1`, [days]);
  const { rows: sources } = await pool.query<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM sources WHERE kind <> 'server' ORDER BY id");
  const { rows: [known] } = await pool.query<{ people: number; identified: number }>(
    "SELECT count(*)::int AS people, count(member_number)::int AS identified FROM profiles WHERE COALESCE(member_number, '') NOT LIKE 'TEST-%'");
  const safe = (n: number) => (n === 0 || n >= method.kMin ? n : null);
  const using = (...ids: string[]) => rows.filter((r) => ids.every((id) => r.apps.includes(id))).reduce((n, r) => n + r.people, 0);
  const apps = sources.map((s) => ({ ...s, people: using(s.id) })).filter((a) => a.people > 0);
  return {
    days, synthetic: isSynthetic(), method: publicMethod(method),
    people: safe(rows.reduce((n, r) => n + r.people, 0)),
    identified: known && known.people >= method.kMin ? known.identified / known.people : null,
    apps: apps.map((a) => ({ ...a, people: safe(a.people) })),
    links: apps.flatMap((a, i) => apps.slice(i + 1).map((b) => ({ from: a.id, to: b.id, people: safe(using(a.id, b.id)) }))).filter((l) => l.people !== 0),
    // How many people use one app, two apps, and so on.
    spread: hideSmall(Array.from({ length: Math.max(0, ...rows.map((r) => r.apps.length)) }, (_, i) => ({ apps: i + 1, people: rows.filter((r) => r.apps.length === i + 1).reduce((n, r) => n + r.people, 0) })), method.kMin),
  };
}

// ---------- Signals: what is arriving ----------

export async function signalsReport({ days }: Scope) {
  const read = clock(currentSpace().settings.timeZone);
  const { timeZone } = currentSpace().settings;
  const found = `FROM analytics_events e WHERE NOT e.is_test AND e.event_time >= now() - make_interval(days => $1)`;
  const [daily, types, sources, refused] = await Promise.all([
    pool.query<{ day: string; source: string; n: number }>(`SELECT to_char(e.event_time AT TIME ZONE $2, 'YYYY-MM-DD') AS day, COALESCE(e.source_id, 'direct') AS source, count(*)::int AS n ${found} GROUP BY 1, 2`, [days, timeZone]),
    pool.query<{ type: string; n: number }>(`SELECT e.type, count(*)::int AS n ${found} GROUP BY 1 ORDER BY 2 DESC, 1`, [days]),
    pool.query<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM sources ORDER BY id"),
    pool.query<{ day: string; n: number }>("SELECT to_char(received_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, count(*)::int AS n FROM events_rejected WHERE received_at >= now() - make_interval(days => $1) GROUP BY 1", [days, timeZone]),
  ]);
  const calendar = daysIn(days, read);
  const total = (id: string) => daily.rows.filter((r) => r.source === id).reduce((n, r) => n + r.n, 0);
  return {
    days, synthetic: isSynthetic(), total: types.rows.reduce((n, t) => n + t.n, 0), refused: refused.rows.reduce((n, r) => n + r.n, 0),
    apps: sources.rows.map((s) => ({ ...s, total: total(s.id) })).sort((a, b) => b.total - a.total || a.id.localeCompare(b.id)),
    daily: calendar.map((day) => ({ day, refused: refused.rows.find((r) => r.day === day)?.n ?? 0, ...Object.fromEntries(daily.rows.filter((r) => r.day === day).map((r) => [r.source, r.n])) })),
    types: types.rows,
  };
}
