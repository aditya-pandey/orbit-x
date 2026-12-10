-- Phase 3: saved profiles, one row per person.
-- A materialized view is a view that also saves its answer. Reading it is
-- fast, but the answer only changes when it is refreshed (rebuilt). The
-- events table is only read here, never changed.
-- Adobe equivalent: Real-Time Customer Profile.

-- A person is the member number if the identity rule (event_people) knows
-- it, otherwise the visitor ID on its own: an unknown visitor still gets a
-- profile. When that visitor signs in later, the identity rule gives their
-- earlier events to the member, so the next refresh folds the unknown
-- profile into the member's one.
--
-- favourite_stand: the most recent choice by event time wins (Adobe: merge
-- policy, timestamp ordered). Ordering by event_time, not arrival, means a
-- choice that arrives late can't overwrite a newer one.
CREATE MATERIALIZED VIEW profiles AS
WITH person_events AS (
  SELECT COALESCE(p.member_number, e.visitor_id::text) AS person_id,
         p.member_number,
         e.id, e.visitor_id, e.type, e.payload, e.event_time
  FROM events e
  JOIN event_people p ON p.event_row_id = e.id
  -- Phase 0 events have no visitor ID and belong to nobody.
  WHERE e.visitor_id IS NOT NULL
)
SELECT person_id,
       member_number,
       array_agg(DISTINCT visitor_id::text ORDER BY visitor_id::text) AS visitor_ids,
       (count(*) FILTER (WHERE type = 'booking.button_clicked'))::int AS clicks,
       min(event_time) AS first_seen,
       max(event_time) AS last_seen,
       (array_agg(payload->>'stand' ORDER BY event_time DESC, id DESC)
          FILTER (WHERE type = 'stand.preference_saved'))[1] AS favourite_stand,
       max(event_time) FILTER (WHERE type = 'stand.preference_saved') AS favourite_stand_at,
       -- now() is worked out at refresh time, so this says how old the answer is.
       now() AS refreshed_at
FROM person_events
GROUP BY person_id, member_number;

-- One row per person. Postgres needs a unique index to refresh the view
-- CONCURRENTLY, which lets pages keep reading the old answer while the new
-- one is built. It also makes lookup by member number fast.
CREATE UNIQUE INDEX profiles_person_id ON profiles (person_id);
