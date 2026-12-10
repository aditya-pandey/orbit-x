-- Page views may carry campaign tags (utm_source, utm_medium, utm_campaign,
-- utm_content, utm_term), which facet.js now reads from the address. They
-- say where a visit came from (Adobe: tracking codes / marketing channels).
-- Additive: the schema only gains optional fields; no event is changed.
UPDATE event_schemas
SET payload_schema = jsonb_set(
  payload_schema,
  '{properties}',
  (payload_schema->'properties') || jsonb_build_object(
    'utmSource',   '{"type":"string","pattern":"^[a-z0-9._-]{1,100}$"}'::jsonb,
    'utmMedium',   '{"type":"string","pattern":"^[a-z0-9._-]{1,100}$"}'::jsonb,
    'utmCampaign', '{"type":"string","pattern":"^[a-z0-9._-]{1,100}$"}'::jsonb,
    'utmContent',  '{"type":"string","pattern":"^[a-z0-9._-]{1,100}$"}'::jsonb,
    'utmTerm',     '{"type":"string","pattern":"^[a-z0-9._-]{1,100}$"}'::jsonb
  )
)
WHERE type = 'page.viewed';
