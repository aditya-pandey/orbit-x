-- Phase 4: the data view for reports. Adobe equivalent: a CJA data view.
-- A plain view (a saved query): it stores nothing and changes no event, so
-- the rules below can change later and every report follows at once.
--
-- One row per event that reports may count, with:
--   person_id  who did it, by the Phase 2 identity rule (member, else browser)
--   is_test    test traffic: smoke tests and the PF-9xxx members they use
--   is_repeat  the same browser sent the same type less than 1 s earlier
--              (a double-click). Reports skip these, so it counts once.
-- Left out: Phase 0 events, which have no visitor ID or event time.
CREATE VIEW analytics_events AS
SELECT e.id,
       e.type,
       e.payload,
       e.visitor_id,
       e.event_time,
       p.member_number,
       COALESCE(p.member_number, e.visitor_id::text) AS person_id,
       (e.type = 'smoke.test' OR COALESCE(p.member_number LIKE 'PF-9%', false)) AS is_test,
       EXISTS (
         SELECT 1 FROM events earlier
         WHERE earlier.visitor_id = e.visitor_id
           AND earlier.type = e.type
           AND earlier.event_time >= e.event_time - interval '1 second'
           AND (earlier.event_time, earlier.id) < (e.event_time, e.id)
       ) AS is_repeat
FROM events e
JOIN event_people p ON p.event_row_id = e.id
WHERE e.visitor_id IS NOT NULL
  AND e.event_time IS NOT NULL;
