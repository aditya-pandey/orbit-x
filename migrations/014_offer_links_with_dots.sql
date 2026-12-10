-- Offer buttons may link to pages with a dot in their path, such as
-- /basket.html or /match.html?id=m2. Still only site paths or #anchors: no
-- scheme is allowed, so a "javascript:" link can never be stored.
ALTER TABLE offers DROP CONSTRAINT IF EXISTS offers_cta_target_check;
ALTER TABLE offers ADD CONSTRAINT offers_cta_target_check
  CHECK (cta_target ~ '^(#[a-z0-9-]+|/[a-zA-Z0-9/_.?=&-]+)$');
