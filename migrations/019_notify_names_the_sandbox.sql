-- Each sandbox is its own schema now, so the "event types changed" message
-- (migration 018) says which one: servers reload only that sandbox's list.
CREATE OR REPLACE FUNCTION notify_schema_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('facet_schemas', TG_TABLE_SCHEMA);
  RETURN NULL;
END;
$$;
