-- Phase 9 (F3, F6, F7, F8): server-side customer events (nullable visitor_id),
-- in-app offer paths + frequency caps + shift quiet hours, and event-triggered journeys.

-- ---------- F3: Server-side events with direct customer_id ----------
ALTER TABLE events ADD COLUMN customer_id text;
CREATE INDEX events_customer_id_idx ON events (customer_id) WHERE customer_id IS NOT NULL;

CREATE OR REPLACE VIEW event_people AS
SELECT e.id AS event_row_id,
       COALESCE(
         e.customer_id,
         (SELECT COALESCE(s.payload->>'memberNumber', s.payload->>'customerId')
            FROM events s
           WHERE s.visitor_id = e.visitor_id
             AND s.type IN ('member.signed_in', 'user.identified')
             AND (s.event_time, s.id) <= (e.event_time, e.id)
           ORDER BY s.event_time DESC, s.id DESC
           LIMIT 1),
         (SELECT COALESCE(s.payload->>'memberNumber', s.payload->>'customerId')
            FROM events s
           WHERE s.visitor_id = e.visitor_id
             AND s.type IN ('member.signed_in', 'user.identified')
             AND (s.event_time, s.id) > (e.event_time, e.id)
           ORDER BY s.event_time, s.id
           LIMIT 1)
       ) AS member_number
FROM events e;

CREATE OR REPLACE VIEW analytics_events AS
SELECT e.id,
       e.type,
       e.payload,
       e.visitor_id,
       e.event_time,
       p.member_number,
       COALESCE(p.member_number, e.visitor_id::text) AS person_id,
       (e.type = 'smoke.test' OR COALESCE(p.member_number LIKE 'PF-9%', false)) AS is_test,
       CASE
         WHEN e.visitor_id IS NULL THEN false
         ELSE EXISTS (
           SELECT 1 FROM events earlier
           WHERE earlier.visitor_id = e.visitor_id
             AND earlier.type = e.type
             AND earlier.event_time >= e.event_time - interval '1 second'
             AND (earlier.event_time, earlier.id) < (e.event_time, e.id)
         )
       END AS is_repeat
FROM events e
JOIN event_people p ON p.event_row_id = e.id
WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
  AND e.event_time IS NOT NULL;

DROP MATERIALIZED VIEW IF EXISTS profiles;

CREATE MATERIALIZED VIEW profiles AS
WITH person_events AS (
  SELECT COALESCE(p.member_number, e.visitor_id::text) AS person_id,
         p.member_number,
         e.id, e.visitor_id, e.type, e.payload, e.event_time
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  WHERE (e.visitor_id IS NOT NULL OR e.customer_id IS NOT NULL)
    AND e.event_time IS NOT NULL
),
base AS (
  SELECT person_id,
         member_number,
         COALESCE(array_agg(DISTINCT visitor_id::text ORDER BY visitor_id::text) FILTER (WHERE visitor_id IS NOT NULL), ARRAY[]::text[]) AS visitor_ids,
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

-- ---------- F6 & F8: App paths on offers, frequency caps & quiet hours ----------
ALTER TABLE offers DROP CONSTRAINT IF EXISTS offers_cta_target_check;
ALTER TABLE offers ADD CONSTRAINT offers_cta_target_check CHECK (cta_target ~ '^(#[a-z0-9-]+|/[a-zA-Z0-9/_?=&-]+)$');
ALTER TABLE offers ADD COLUMN max_impressions_7d integer CHECK (max_impressions_7d IS NULL OR max_impressions_7d >= 1);
ALTER TABLE offers ADD COLUMN quiet_during_shift boolean NOT NULL DEFAULT false;

-- ---------- F7: Event-triggered journeys ----------
ALTER TABLE journeys ALTER COLUMN entry_segment_id DROP NOT NULL;
ALTER TABLE journeys ADD COLUMN trigger_type text NOT NULL DEFAULT 'audience' CHECK (trigger_type IN ('audience', 'event'));
ALTER TABLE journeys ADD COLUMN trigger_event_type text;
ALTER TABLE journey_runs ADD COLUMN trigger_event_id uuid;
CREATE UNIQUE INDEX journey_runs_trigger_event ON journey_runs (journey_id, trigger_event_id) WHERE trigger_event_id IS NOT NULL;
