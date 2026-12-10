-- The control area: which workspaces exist, their sandboxes and settings.
-- (Adobe: organizations and sandboxes.) Each sandbox is its own Postgres
-- schema, built by the workspace migrations in migrations/*.sql, so a
-- workspace's events, profiles, audiences and journeys never mix with
-- another's. This schema holds only what's needed to find them.

CREATE TABLE workspaces (
  id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                     text        NOT NULL UNIQUE CHECK (slug ~ '^[a-z][a-z0-9-]{1,30}$'),
  name                     text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- Settings that used to live in .env, one set per workspace.
  time_zone                text        NOT NULL DEFAULT 'UTC',
  currency                 text        NOT NULL DEFAULT 'GBP' CHECK (currency ~ '^[A-Z]{3}$'),
  retention_days           integer     NOT NULL DEFAULT 395 CHECK (retention_days >= 1),
  primary_conversion_event text        NOT NULL DEFAULT 'order.completed' CHECK (primary_conversion_event ~ '^[a-z0-9._-]{1,80}$'),
  primary_conversion_label text        NOT NULL DEFAULT 'Conversions',
  allow_test_traffic       boolean     NOT NULL DEFAULT false,
  app_url                  text        NOT NULL DEFAULT '',
  created_at               timestamptz NOT NULL DEFAULT now()
);

-- A sandbox is one copy of a workspace's data: prod for real traffic, dev
-- for trying things. schema_name is the Postgres schema that holds it.
CREATE TABLE sandboxes (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid        NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (name ~ '^[a-z][a-z0-9-]{0,19}$'),
  schema_name  text        NOT NULL UNIQUE CHECK (schema_name ~ '^ws_[a-z0-9_]{1,55}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);

-- Websites allowed to send to a sandbox from a browser (CORS).
CREATE TABLE allowed_origins (
  sandbox_id uuid NOT NULL REFERENCES sandboxes (id) ON DELETE CASCADE,
  origin     text NOT NULL CHECK (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  PRIMARY KEY (sandbox_id, origin)
);

-- Running servers reload the list when any of this changes.
CREATE FUNCTION notify_spaces_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('facet_spaces', TG_TABLE_NAME);
  RETURN NULL;
END;
$$;
CREATE TRIGGER workspaces_changed AFTER INSERT OR UPDATE OR DELETE ON workspaces FOR EACH STATEMENT EXECUTE FUNCTION notify_spaces_change();
CREATE TRIGGER sandboxes_changed AFTER INSERT OR UPDATE OR DELETE ON sandboxes FOR EACH STATEMENT EXECUTE FUNCTION notify_spaces_change();
CREATE TRIGGER origins_changed AFTER INSERT OR UPDATE OR DELETE ON allowed_origins FOR EACH STATEMENT EXECUTE FUNCTION notify_spaces_change();
