// Packs: one JSON file describing a site's event types, write keys,
// audiences, spots, offers and journeys, applied to the current sandbox in
// one transaction. Used by npm run configure and by the Connect page's
// templates (packs/*.json). Adobe equivalent: a sandbox's configuration, or
// an industry template.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { currentSpace, pool } from "./db.ts";
import { findSourceInSchema, hashWriteKey, loadSchemaRegistry } from "./schemas.ts";
import { allSpaces } from "./spaces.ts";

export type Pack = {
  title?: string;
  description?: string;
  replaceStarter?: boolean;
  schemas?: {
    type: string;
    sourceKind?: "web" | "mobile" | "server" | "any";
    payloadSchema: Record<string, unknown>;
    labelSingular: string;
    labelPlural: string;
  }[];
  sources?: {
    id: string;
    name: string;
    kind: "web" | "mobile" | "server";
    // Left out (go-live does this for production), an app that already
    // exists keeps the key it has, and a new one has none until one is issued.
    writeKey?: string;
  }[];
  segments?: {
    name: string;
    description?: string;
    rule: Record<string, unknown>;
  }[];
  placements?: {
    key: string;
    name: string;
    description?: string;
    pageUrl?: string | null;
  }[];
  offers?: {
    name: string;
    placement: string;
    segmentName?: string | null;
    priority: number;
    headline: string;
    body: string;
    ctaLabel: string;
    ctaTarget: string;
    maxImpressions7d?: number | null;
    quietDuringShift?: boolean;
  }[];
  journeys?: {
    name: string;
    description?: string;
    triggerType: "audience" | "event";
    entrySegmentName?: string | null;
    triggerEventType?: string | null;
    goalEventType?: string | null;
    publish?: boolean;
    steps: Record<string, unknown>[];
  }[];
};

const STARTER_TYPES = ["booking.button_clicked", "member.signed_in", "stand.preference_saved"];
const STARTER_SEGMENTS = ["Keen bookers", "Open-stand fans", "Clicked but never signed in"];
const STARTER_OFFERS = ["Join and sit free", "Season ticket", "Sun cream in the open stand", "Next match"];

// JSON with object keys sorted, so two values compare equal whatever order
// their keys were written in (jsonb keeps keys in its own order).
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export type PackResult = { notes: string[]; summary: string };

// Applies a pack to the current sandbox (call inside a space). All of it or
// none: one transaction. Live journeys are never changed (see below).
export async function applyPack(pack: Pack): Promise<PackResult> {
  const keyNotes: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (pack.replaceStarter) {
      await client.query("DELETE FROM journeys WHERE name = 'Win back clickers'");
      await client.query("DELETE FROM offers WHERE name = ANY ($1)", [STARTER_OFFERS]);
      await client.query("DELETE FROM segments WHERE name = ANY ($1)", [STARTER_SEGMENTS]);
      await client.query("DELETE FROM event_schemas WHERE type = ANY ($1)", [STARTER_TYPES]);
      await client.query("DELETE FROM sources WHERE id = 'pf-web'");
    }
    for (const s of pack.schemas ?? []) {
      await client.query(
        `INSERT INTO event_schemas (type, source_kind, payload_schema, label_singular, label_plural, active)
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT (type) DO UPDATE SET
           source_kind = EXCLUDED.source_kind,
           payload_schema = EXCLUDED.payload_schema,
           label_singular = EXCLUDED.label_singular,
           label_plural = EXCLUDED.label_plural,
           active = true`,
        [s.type, s.sourceKind ?? "any", s.payloadSchema, s.labelSingular, s.labelPlural],
      );
    }
    for (const src of pack.sources ?? []) {
      // A key that works in two sandboxes is refused in both (spaces.ts), so
      // a pack applied to a second one must not bring the first one's key. The
      // app is still added, with no usable key until one is issued in Setup.
      const taken = src.writeKey ? allSpaces().find((s) => s.schema !== currentSpace().schema && findSourceInSchema(s.schema, src.writeKey!)) : undefined;
      if (taken) keyNotes.push(`${src.name}: its key already belongs to ${taken.workspaceSlug}/${taken.sandbox}. Issue a new key for it here in Setup, Connected apps.`);
      const hash = src.writeKey && !taken ? hashWriteKey(src.writeKey) : null;
      await client.query(
        `INSERT INTO sources (id, name, kind, write_key_hash, active)
         VALUES ($1, $2, $3, COALESCE($4, $5), true)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           kind = EXCLUDED.kind,
           write_key_hash = CASE WHEN $6 THEN EXCLUDED.write_key_hash ELSE sources.write_key_hash END,
           active = true`,
        [src.id, src.name, src.kind, hash, `no-key-${randomUUID()}`, Boolean(src.writeKey)],
      );
    }

    const segmentIds = new Map<string, string>();
    // An audience named by an offer or journey may come from this pack or
    // already exist (a starter audience). If it exists nowhere, stop: saving
    // the offer with no audience would quietly show it to everyone.
    const audienceId = async (name: string, usedBy: string): Promise<string> => {
      const known = segmentIds.get(name);
      if (known) return known;
      const found = await client.query<{ id: string }>("SELECT id FROM segments WHERE name = $1", [name]);
      if (!found.rows[0]) throw new Error(`${usedBy} names audience "${name}", which doesn't exist`);
      segmentIds.set(name, found.rows[0].id);
      return found.rows[0].id;
    };
    for (const seg of pack.segments ?? []) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO segments (name, description, rule)
         VALUES ($1, $2, $3)
         ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description, rule = EXCLUDED.rule
         RETURNING id`,
        [seg.name, seg.description ?? "", seg.rule],
      );
      segmentIds.set(seg.name, res.rows[0]!.id);
    }

    // Offer spots (placements): named before the offers that use them.
    for (const pl of pack.placements ?? []) {
      await client.query(
        `INSERT INTO placements (key, name, description, page_url) VALUES ($1, $2, $3, $4)
         ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, page_url = EXCLUDED.page_url`,
        [pl.key, pl.name, pl.description ?? "", pl.pageUrl ?? null],
      );
    }

    const offerIds = new Map<string, string>();
    for (const off of pack.offers ?? []) {
      // A placement the pack didn't describe still gets a row, named from its key.
      await client.query(
        `INSERT INTO placements (key, name) VALUES ($1, initcap(replace($1, '-', ' '))) ON CONFLICT (key) DO NOTHING`,
        [off.placement],
      );
      const segId = off.segmentName ? await audienceId(off.segmentName, `Offer "${off.name}"`) : null;
      const res = await client.query<{ id: string }>(
        `INSERT INTO offers (name, placement, segment_id, priority, headline, body, cta_label, cta_target, max_impressions_7d, quiet_during_shift)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (name) DO UPDATE SET
           placement = EXCLUDED.placement, segment_id = EXCLUDED.segment_id, priority = EXCLUDED.priority,
           headline = EXCLUDED.headline, body = EXCLUDED.body, cta_label = EXCLUDED.cta_label,
           cta_target = EXCLUDED.cta_target, max_impressions_7d = EXCLUDED.max_impressions_7d,
           quiet_during_shift = EXCLUDED.quiet_during_shift
         RETURNING id`,
        [off.name, off.placement, segId, off.priority, off.headline, off.body, off.ctaLabel, off.ctaTarget, off.maxImpressions7d ?? null, off.quietDuringShift ?? false],
      );
      offerIds.set(off.name, res.rows[0]!.id);
    }

    const draftsMade: string[] = [];
    for (const j of pack.journeys ?? []) {
      const entrySegId = j.triggerType === "audience" && j.entrySegmentName ? await audienceId(j.entrySegmentName, `Journey "${j.name}"`) : null;
      // Offers are named in packs; journeys store their ids. Branch paths
      // (yes/no) and branch conditions naming an audience are resolved too.
      const resolve = async (steps: Record<string, unknown>[]): Promise<Record<string, unknown>[]> => {
        const out: Record<string, unknown>[] = [];
        for (const st of steps) {
          if (st.kind === "show_offer" && typeof st.offerName === "string") {
            const { offerName, ...rest } = st;
            const offerId = offerIds.get(offerName);
            if (!offerId) throw new Error(`Journey "${j.name}" shows offer "${offerName}", which isn't in this pack`);
            out.push({ ...rest, offerId });
          } else if (st.kind === "branch") {
            const condition = { ...(st.condition as Record<string, unknown>) };
            if (typeof condition.segmentName === "string") {
              condition.segmentId = await audienceId(condition.segmentName, `Journey "${j.name}"`);
              delete condition.segmentName;
            }
            out.push({ ...st, condition, yes: await resolve(st.yes as Record<string, unknown>[]), no: await resolve(st.no as Record<string, unknown>[]) });
          } else {
            out.push(st);
          }
        }
        return out;
      };
      const resolvedSteps = await resolve(j.steps);
      const definition = { triggerType: j.triggerType, entrySegId, triggerEventType: j.triggerEventType ?? null, goalEventType: j.goalEventType ?? null, steps: resolvedSteps };

      // A live journey has people part-way through its steps. Changing the
      // steps under them would move them to different steps, so a changed
      // live journey gets a draft "(pack update)" to review and publish.
      const existing = await client.query<{ status: string; trigger_type: string; entry_segment_id: string | null; trigger_event_type: string | null; goal_event_type: string | null; steps: unknown }>(
        "SELECT status, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps FROM journeys WHERE name = $1",
        [j.name],
      );
      const live = existing.rows[0];
      if (live?.status === "live") {
        const same = canonical({ triggerType: live.trigger_type, entrySegId: live.entry_segment_id, triggerEventType: live.trigger_event_type, goalEventType: live.goal_event_type, steps: live.steps })
          === canonical(definition);
        await client.query("UPDATE journeys SET description = $2 WHERE name = $1", [j.name, j.description ?? ""]);
        if (!same) {
          const draftName = `${j.name} (pack update)`.slice(0, 80);
          await client.query(
            `INSERT INTO journeys (name, description, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft')
             ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description, trigger_type = EXCLUDED.trigger_type,
               entry_segment_id = EXCLUDED.entry_segment_id, trigger_event_type = EXCLUDED.trigger_event_type,
               goal_event_type = EXCLUDED.goal_event_type, steps = EXCLUDED.steps
             WHERE journeys.status = 'draft'`,
            [draftName, j.description ?? "", j.triggerType, entrySegId, definition.triggerEventType, definition.goalEventType, JSON.stringify(resolvedSteps)],
          );
          draftsMade.push(`"${j.name}" is live, so its changes were saved as the draft "${draftName}". Stop the live one and publish the draft when ready.`);
        }
        continue;
      }
      await client.query(
        `INSERT INTO journeys (name, description, trigger_type, entry_segment_id, trigger_event_type, goal_event_type, steps, status, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (name) DO UPDATE SET
           description = EXCLUDED.description, trigger_type = EXCLUDED.trigger_type,
           entry_segment_id = EXCLUDED.entry_segment_id, trigger_event_type = EXCLUDED.trigger_event_type,
           goal_event_type = EXCLUDED.goal_event_type, steps = EXCLUDED.steps`,
        [j.name, j.description ?? "", j.triggerType, entrySegId, definition.triggerEventType, definition.goalEventType, JSON.stringify(resolvedSteps), j.publish ? "live" : "draft", j.publish ? new Date() : null],
      );
    }

    await client.query("COMMIT");
    await loadSchemaRegistry();
    return {
      notes: [...keyNotes, ...draftsMade],
      summary: `Configured ${pack.schemas?.length ?? 0} event type(s), ${pack.sources?.length ?? 0} source(s), ${pack.segments?.length ?? 0} audience(s), ${pack.placements?.length ?? 0} spot(s), ${pack.offers?.length ?? 0} offer(s), ${pack.journeys?.length ?? 0} journey(s)`,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// The template packs in packs/, for the Connect page.
const PACKS_DIR = path.join(import.meta.dirname, "..", "packs");
export const PACK_NAME = /^[a-z0-9-]{1,60}$/;

export async function listPacks(): Promise<{ name: string; pack: Pack }[]> {
  const files = (await readdir(PACKS_DIR)).filter((f) => f.endsWith(".json")).sort();
  const out = [];
  for (const file of files) {
    const pack = JSON.parse(await readFile(path.join(PACKS_DIR, file), "utf8")) as Pack;
    out.push({ name: file.replace(/\.json$/, ""), pack });
  }
  return out;
}

export async function readPack(name: string): Promise<Pack | null> {
  if (!PACK_NAME.test(name)) return null;
  try {
    return JSON.parse(await readFile(path.join(PACKS_DIR, `${name}.json`), "utf8")) as Pack;
  } catch {
    return null;
  }
}
