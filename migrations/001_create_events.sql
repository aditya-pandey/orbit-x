-- Creates the event log: one row per thing that happened.
-- This table is append-only: rows are inserted, never updated or deleted.

CREATE TABLE events (
  -- gen_random_uuid() is built into Postgres 13+, so no extension is needed.
  id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  type    text        NOT NULL,
  -- Server receive time. The browser's own clock goes in payload.clientTs.
  ts      timestamptz NOT NULL DEFAULT now(),
  payload jsonb       NOT NULL DEFAULT '{}'
);

-- The debug page always asks for "newest first", so index ts in that order.
CREATE INDEX events_ts_desc_idx ON events (ts DESC);
