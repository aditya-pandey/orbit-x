-- Phase 5: segments. Adobe equivalent: segment definitions (audiences) and
-- their memberships, with realized and exited statuses.
--
-- segments holds the rules people write. segment_members is worked out from
-- profiles and events after each profile rebuild, so it may be changed and
-- rebuilt freely. The events table is still never changed.

CREATE TABLE segments (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text        NOT NULL UNIQUE,
  description  text        NOT NULL DEFAULT '',
  -- {"all": [condition, ...]}: every condition must be true. The shape is
  -- checked by the API (src/segments.ts) before a rule is saved.
  rule         jsonb       NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  evaluated_at timestamptz
);

-- One row per stay in a segment. exited_at NULL means "in it now"
-- (Adobe: realized). Leaving sets exited_at (Adobe: exited). Coming back
-- later adds a new row, so the history is kept.
CREATE TABLE segment_members (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  segment_id uuid        NOT NULL REFERENCES segments (id) ON DELETE CASCADE,
  person_id  text        NOT NULL,
  -- Test traffic (smoke tests, PF-9xxx members) is kept, so the smoke test
  -- can check it, but left out of every count people see.
  is_test    boolean     NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  exited_at  timestamptz
);

-- At most one open stay per person per segment.
CREATE UNIQUE INDEX segment_members_open ON segment_members (segment_id, person_id) WHERE exited_at IS NULL;
CREATE INDEX segment_members_person ON segment_members (person_id);

-- Three starter segments.
INSERT INTO segments (name, description, rule) VALUES
  ('Keen bookers',
   'Clicked book at least 3 times in the last 30 days.',
   '{"all": [{"kind": "event_count", "eventType": "booking.button_clicked", "operator": ">=", "count": 3, "withinDays": 30}]}'),
  ('Open-stand fans',
   'Their favourite stand is the open stand.',
   '{"all": [{"kind": "favourite_stand", "value": "open"}]}'),
  ('Clicked but never signed in',
   'Unknown visitors who clicked book in the last 30 days. Adobe: an abandoner audience.',
   '{"all": [{"kind": "member_status", "value": "unknown"}, {"kind": "event_count", "eventType": "booking.button_clicked", "operator": ">=", "count": 1, "withinDays": 30}]}');
