-- Phase 1: adds what collection hardening needs. New columns on events
-- (event identity, visitor, the three clocks) and a table for rejected requests.
-- ADD COLUMN changes no existing row, so the events log stays append-only.

ALTER TABLE events
  -- Named by the browser. UNIQUE (below) is what makes retries safe.
  ADD COLUMN event_id   uuid,
  -- Anonymous ID for one browser, like an ECID.
  ADD COLUMN visitor_id uuid,
  -- When it happened, by the device clock (may be wrong).
  ADD COLUMN client_ts  timestamptz,
  -- When the device sent it, by the same device clock.
  ADD COLUMN sent_at    timestamptz,
  -- When it happened, corrected for the device clock's error.
  ADD COLUMN event_time timestamptz;

-- Phase 0 rows keep NULL here. A unique index allows many NULLs.
CREATE UNIQUE INDEX events_event_id_key ON events (event_id);

-- Supports the "likely duplicate" check: same visitor, same type, close in time.
CREATE INDEX events_visitor_type_time_idx ON events (visitor_id, type, event_time);

-- Requests we refused, kept so a broken tag is visible instead of silent.
-- Append-only, like events.
CREATE TABLE events_rejected (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  received_at timestamptz NOT NULL DEFAULT now(),
  reason_code text        NOT NULL,
  reason      text        NOT NULL,
  raw_body    text        NOT NULL
);

CREATE INDEX events_rejected_received_at_idx ON events_rejected (received_at DESC);
