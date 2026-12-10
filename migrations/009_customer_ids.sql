-- Going live: the identity rule also understands user.identified, the
-- general "this browser belongs to customer X" event any website can send
-- (Facet.identify("cust-123")). The demo's member.signed_in keeps working.
-- Same rule as 003_identity.sql; only the event types and ID field change.
-- CREATE OR REPLACE keeps the views that are built on this one (profiles,
-- analytics_events) working, because the columns stay the same.
CREATE OR REPLACE VIEW event_people AS
SELECT e.id AS event_row_id,
       COALESCE(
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

-- Records that a person was forgotten (deleted on request), without keeping
-- who they were: only when, and how much was deleted. Needed to show that a
-- deletion request was carried out.
CREATE TABLE deletion_log (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deleted_at     timestamptz NOT NULL DEFAULT now(),
  reason         text        NOT NULL,
  events_deleted integer     NOT NULL,
  browsers       integer     NOT NULL
);
