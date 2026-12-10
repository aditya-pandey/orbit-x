-- Phase 8 (F1, F2, F4): data-driven event schemas, source write keys,
-- and timestamp-merged profile attributes.
-- Additive migration: existing events stay untouched; profiles is rebuilt from
-- the append-only events log with the new attributes column.

-- ---------- F1: Event schemas as data ----------
CREATE TABLE event_schemas (
  type           text        PRIMARY KEY,
  source_kind    text        NOT NULL CHECK (source_kind IN ('web', 'mobile', 'server', 'any')),
  payload_schema jsonb       NOT NULL,
  label_singular text        NOT NULL,
  label_plural   text        NOT NULL,
  active         boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Baseline schemas for the starter site and generic web tracking.
-- Additional apps register their own schemas via POST /api/schemas or npm run configure.
INSERT INTO event_schemas (type, source_kind, payload_schema, label_singular, label_plural) VALUES
  ('booking.button_clicked', 'any', '{"type":"object","required":["page","label"],"additionalProperties":false,"properties":{"page":{"type":"string","minLength":1,"maxLength":2048},"label":{"type":"string","minLength":1,"maxLength":200}}}', 'booking click', 'booking clicks'),
  ('member.signed_in',       'any', '{"type":"object","required":["memberNumber"],"additionalProperties":false,"properties":{"memberNumber":{"type":"string","pattern":"^PF-[0-9]{4}$"}}}', 'sign-in', 'sign-ins'),
  ('stand.preference_saved', 'any', '{"type":"object","required":["stand"],"additionalProperties":false,"properties":{"stand":{"type":"string","enum":["covered","open"]}}}', 'stand choice', 'stand choices'),
  ('page.viewed',            'any', '{"type":"object","required":["url"],"additionalProperties":false,"properties":{"url":{"type":"string","minLength":1,"maxLength":2048},"title":{"type":"string","maxLength":300},"referrer":{"type":"string","maxLength":2048}}}', 'page view', 'page views'),
  ('link.clicked',           'any', '{"type":"object","required":["url"],"additionalProperties":false,"properties":{"url":{"type":"string","minLength":1,"maxLength":2048},"text":{"type":"string","maxLength":200}}}', 'link click', 'link clicks'),
  ('form.submitted',         'any', '{"type":"object","required":["formId"],"additionalProperties":false,"properties":{"formId":{"type":"string","minLength":1,"maxLength":100}}}', 'form submission', 'form submissions'),
  ('user.identified',        'any', '{"type":"object","required":["customerId"],"additionalProperties":false,"properties":{"customerId":{"type":"string","pattern":"^[A-Za-z0-9._@:+-]{1,128}$"}}}', 'identification', 'identifications'),
  ('offer.displayed',        'any', '{"type":"object","required":["offerId","placement"],"additionalProperties":false,"properties":{"offerId":{"type":"string","format":"uuid"},"placement":{"type":"string","pattern":"^[a-z0-9-]{1,40}$"}}}', 'offer shown', 'offers shown'),
  ('offer.clicked',          'any', '{"type":"object","required":["offerId","placement"],"additionalProperties":false,"properties":{"offerId":{"type":"string","format":"uuid"},"placement":{"type":"string","pattern":"^[a-z0-9-]{1,40}$"}}}', 'offer click', 'offer clicks'),
  ('profile.updated',        'any', '{"type":"object","minProperties":1,"additionalProperties":true}', 'profile update', 'profile updates'),
  ('smoke.test',             'any', '{"type":"object","required":["marker"],"additionalProperties":false,"properties":{"marker":{"type":"string","minLength":1,"maxLength":200}}}', 'smoke test', 'smoke tests');

-- ---------- F2: Sources with hashed write keys ----------
CREATE TABLE sources (
  id             text        PRIMARY KEY,
  name           text        NOT NULL,
  kind           text        NOT NULL CHECK (kind IN ('web', 'mobile', 'server')),
  write_key_hash text        NOT NULL UNIQUE,
  active         boolean     NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Default starter web source (key: facet_pf_web_dev)
INSERT INTO sources (id, name, kind, write_key_hash) VALUES
  ('pf-web', 'Starter Web', 'web', '07e539b8fc86f5aecfa08ecc7b9041b5a7832af05e77457b9c7c6538c3c36c99');

ALTER TABLE events ADD COLUMN source_id text REFERENCES sources(id);

-- ---------- F4: Profile attributes (timestamp-merged jsonb) ----------
DROP MATERIALIZED VIEW IF EXISTS profiles;

CREATE MATERIALIZED VIEW profiles AS
WITH person_events AS (
  SELECT COALESCE(p.member_number, e.visitor_id::text) AS person_id,
         p.member_number,
         e.id, e.visitor_id, e.type, e.payload, e.event_time
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE e.visitor_id IS NOT NULL
),
base AS (
  SELECT person_id,
         member_number,
         array_agg(DISTINCT visitor_id::text ORDER BY visitor_id::text) AS visitor_ids,
         (count(*) FILTER (WHERE type = 'booking.button_clicked'))::int AS clicks,
         min(event_time) AS first_seen,
         max(event_time) AS last_seen,
         (array_agg(payload->>'stand' ORDER BY event_time DESC, id DESC)
            FILTER (WHERE type = 'stand.preference_saved'))[1] AS favourite_stand,
         max(event_time) FILTER (WHERE type = 'stand.preference_saved') AS favourite_stand_at
  FROM person_events
  GROUP BY person_id, member_number
)
SELECT b.*,
       COALESCE(
         (SELECT jsonb_object_agg(kv.key, kv.value)
            FROM (
              SELECT DISTINCT ON (e2.key) e2.key, e2.value
                FROM person_events pe
                CROSS JOIN LATERAL jsonb_each(pe.payload) AS e2(key, value)
               WHERE pe.person_id = b.person_id
                 AND pe.type = 'profile.updated'
               ORDER BY e2.key, pe.event_time DESC, pe.id DESC
            ) kv),
         '{}'::jsonb
       ) AS attributes,
       now() AS refreshed_at
FROM base b;

CREATE UNIQUE INDEX profiles_person_id ON profiles (person_id);
