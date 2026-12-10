-- Phase 2: works out which member each event belongs to.
-- A view is a saved query. It stores nothing, so events is not touched, and
-- the rule can be changed later without changing any stored event.

-- The rule, for each event, looking only at sign-ins from the same browser:
--   1. Take the last member who signed in at or before the event.
--   2. If there is none, take the first member who signs in after it (a guess).
--   3. If nobody ever signs in on that browser, the member is unknown (NULL).
-- Step 1 is what keeps two people on a shared browser apart.
CREATE VIEW event_people AS
SELECT e.id AS event_row_id,
       COALESCE(
         (SELECT s.payload->>'memberNumber'
            FROM events s
           WHERE s.visitor_id = e.visitor_id
             AND s.type = 'member.signed_in'
             AND (s.event_time, s.id) <= (e.event_time, e.id)
           ORDER BY s.event_time DESC, s.id DESC
           LIMIT 1),
         (SELECT s.payload->>'memberNumber'
            FROM events s
           WHERE s.visitor_id = e.visitor_id
             AND s.type = 'member.signed_in'
             AND (s.event_time, s.id) > (e.event_time, e.id)
           ORDER BY s.event_time, s.id
           LIMIT 1)
       ) AS member_number
FROM events e;
