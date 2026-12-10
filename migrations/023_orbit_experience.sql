-- orbit Experience sandbox upgrade:
-- 1. Emit schema change notifications on orbit_schemas.
-- 2. Project source_id into analytics_events for multi-app adoption & filtering.
-- 3. Rebuild profiles without legacy demo-club columns, adding event_count and
--    sources_used across all connected apps.

CREATE OR REPLACE FUNCTION notify_schema_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('orbit_schemas', TG_TABLE_SCHEMA);
  RETURN NULL;
END;
$$;

-- Ensure nudge.displayed and nudge.clicked schemas exist in every sandbox
-- so both web SDK placements and in-app experience telemetry validate out of the box.
INSERT INTO event_schemas (type, source_kind, payload_schema, label_singular, label_plural) VALUES
  ('nudge.displayed', 'any', '{"type":"object","required":["nudgeId","placement"],"additionalProperties":false,"properties":{"nudgeId":{"type":"string","minLength":1,"maxLength":80},"placement":{"type":"string","pattern":"^[a-z0-9-]{1,40}$"}}}', 'nudge shown', 'nudges shown'),
  ('nudge.clicked',   'any', '{"type":"object","required":["nudgeId","placement"],"additionalProperties":false,"properties":{"nudgeId":{"type":"string","minLength":1,"maxLength":80},"placement":{"type":"string","pattern":"^[a-z0-9-]{1,40}$"}}}', 'nudge click', 'nudge clicks')
ON CONFLICT (type) DO NOTHING;

-- Retire legacy demo-club favourite_stand segments/offers/schemas if present in starter schemas.
DELETE FROM journeys WHERE name = 'Win back clickers';
DELETE FROM offers WHERE name = 'Sun cream in the open stand';
DELETE FROM segments WHERE rule::text LIKE '%favourite_stand%';
DELETE FROM event_schemas WHERE type = 'stand.preference_saved';

CREATE OR REPLACE VIEW analytics_events AS
SELECT e.id,
       e.type,
       e.payload,
       e.visitor_id,
       e.event_time,
       p.member_number,
       COALESCE(p.member_number, e.visitor_id::text) AS person_id,
       (e.type = 'smoke.test' OR COALESCE(p.member_number LIKE 'TEST-%' OR p.member_number LIKE 'PF-9%', false)) AS is_test,
       CASE
         WHEN e.visitor_id IS NULL THEN false
         ELSE EXISTS (
           SELECT 1 FROM events earlier
           WHERE earlier.visitor_id = e.visitor_id
             AND earlier.type = e.type
             AND earlier.event_time >= e.event_time - interval '1 second'
             AND (earlier.event_time, earlier.id) < (e.event_time, e.id)
         )
       END AS is_repeat,
       e.source_id
FROM events e
JOIN event_people p ON p.event_row_id = e.id
WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
  AND e.event_time IS NOT NULL;

DROP MATERIALIZED VIEW IF EXISTS profiles;

CREATE MATERIALIZED VIEW profiles AS
WITH person_events AS (
  SELECT COALESCE(p.member_number, e.visitor_id::text) AS person_id,
         p.member_number,
         e.id, e.visitor_id, e.source_id, e.type, e.payload, e.event_time
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
    AND e.event_time IS NOT NULL
),
base AS (
  SELECT person_id,
         member_number,
         COALESCE(array_agg(DISTINCT visitor_id::text ORDER BY visitor_id::text) FILTER (WHERE visitor_id IS NOT NULL), ARRAY[]::text[]) AS visitor_ids,
         COALESCE(array_agg(DISTINCT source_id ORDER BY source_id) FILTER (WHERE source_id IS NOT NULL), ARRAY[]::text[]) AS sources_used,
         count(*)::int AS event_count,
         min(event_time) AS first_seen,
         max(event_time) AS last_seen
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
