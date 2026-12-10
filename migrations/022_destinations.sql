-- Phase D2: destinations (Adobe: destinations and audience activation).
-- A destination is a web address (a webhook) told whenever someone enters
-- or leaves the audiences linked to it. Changes wait in a queue (an
-- "outbox") written in the same transaction as the membership change, so
-- none is lost if the server stops or the receiver is down.

CREATE TABLE destinations (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text        NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  kind            text        NOT NULL DEFAULT 'webhook' CHECK (kind IN ('webhook')),
  url             text        NOT NULL CHECK (url ~ '^https?://\S+$' AND length(url) <= 500),
  -- Signs every delivery (HMAC-SHA256) so the receiver knows it's from us.
  -- Shown once; kept because signing needs it.
  secret          text        NOT NULL,
  -- Profile attributes to include with each person (none by default).
  attributes      text[]      NOT NULL DEFAULT '{}',
  active          boolean     NOT NULL DEFAULT true,
  -- After a failed delivery: how many in a row, and when to try again.
  failures        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE destination_audiences (
  destination_id uuid        NOT NULL REFERENCES destinations (id) ON DELETE CASCADE,
  segment_id     uuid        NOT NULL REFERENCES segments (id) ON DELETE CASCADE,
  added_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (destination_id, segment_id)
);

-- The outbox: changes not yet delivered, oldest first. Delivered rows are
-- removed; the deliveries table keeps the record.
CREATE TABLE destination_queue (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  destination_id uuid        NOT NULL REFERENCES destinations (id) ON DELETE CASCADE,
  segment_id     uuid        NOT NULL REFERENCES segments (id) ON DELETE CASCADE,
  person_id      text        NOT NULL,
  change         text        NOT NULL CHECK (change IN ('entered', 'exited')),
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX destination_queue_next ON destination_queue (destination_id, id);

CREATE TABLE destination_deliveries (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  destination_id uuid        NOT NULL REFERENCES destinations (id) ON DELETE CASCADE,
  kind           text        NOT NULL CHECK (kind IN ('changes', 'test')),
  changes        integer     NOT NULL,
  ok             boolean     NOT NULL,
  http_status    integer,
  error          text,
  duration_ms    integer     NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX destination_deliveries_recent ON destination_deliveries (destination_id, created_at DESC);
