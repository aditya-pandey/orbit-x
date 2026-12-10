-- Phase D1: CSV imports (Adobe: batch ingestion / a dataflow run).
-- Imported rows become ordinary events (append-only, with a customer ID),
-- so profiles, audiences and analytics need no changes. This table keeps the
-- history of imports: what was imported, by whom, and how it went.

CREATE TABLE imports (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name   text        NOT NULL CHECK (length(file_name) <= 200),
  event_type  text        NOT NULL,
  rows_total  integer     NOT NULL,
  stored      integer     NOT NULL,
  duplicates  integer     NOT NULL,
  refused     integer     NOT NULL,
  -- The first problems only (row number, code, message): never the rows.
  problems    jsonb       NOT NULL DEFAULT '[]',
  imported_by text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Imported events name this source. It has no usable key (the hash is of a
-- random value nobody keeps), so nothing can send to it from outside.
INSERT INTO sources (id, name, kind, write_key_hash)
VALUES ('csv-import', 'CSV imports', 'server', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))
ON CONFLICT (id) DO NOTHING;
