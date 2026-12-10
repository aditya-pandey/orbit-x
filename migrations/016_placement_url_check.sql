-- Fixes 015's page_url rule: Postgres regular expressions allow at most 255
-- repeats, so "{1,300}" failed whenever a page address was saved. Same
-- rule, with the length checked separately.
ALTER TABLE placements DROP CONSTRAINT placements_page_url_check;
ALTER TABLE placements ADD CONSTRAINT placements_page_url_check
  CHECK (page_url ~ '^https?://\S+$' AND length(page_url) <= 300);
