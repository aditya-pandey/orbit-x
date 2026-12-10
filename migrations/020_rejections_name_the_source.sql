-- A refused event now remembers which write key sent it (when the key was
-- valid), so the Connect page can say "your website's events are being
-- refused, and here's why" for each source.
ALTER TABLE events_rejected ADD COLUMN source_id text;
CREATE INDEX events_rejected_source ON events_rejected (source_id, received_at DESC) WHERE source_id IS NOT NULL;
