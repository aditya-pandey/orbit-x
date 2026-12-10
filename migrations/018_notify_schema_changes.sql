-- Tell running servers when event types or sources change, so they reload
-- them without a restart. Postgres's own messaging: pg_notify sends a
-- message on a channel, and every connection that ran LISTEN on that
-- channel receives it (src/schemas.ts listens). Whoever makes the change
-- (the API, npm run configure, or psql) doesn't need to know about it.
CREATE FUNCTION notify_schema_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('facet_schemas', TG_TABLE_NAME);
  RETURN NULL;
END;
$$;

-- FOR EACH STATEMENT: one message per change, even if it touched many rows.
CREATE TRIGGER event_schemas_changed AFTER INSERT OR UPDATE OR DELETE ON event_schemas
  FOR EACH STATEMENT EXECUTE FUNCTION notify_schema_change();
CREATE TRIGGER sources_changed AFTER INSERT OR UPDATE OR DELETE ON sources
  FOR EACH STATEMENT EXECUTE FUNCTION notify_schema_change();
