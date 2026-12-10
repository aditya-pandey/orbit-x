-- People who use the console, what they may do in each workspace, and a
-- record of every change they make. (Adobe: users, product profiles and
-- roles in the Admin Console, and the audit log.)

-- A user signs in with a login (an email address, or a plain name such as
-- "admin") and a password, stored only as a slow scrypt hash. A platform
-- admin (the owner of this Facet) can do everything, in every workspace.
CREATE TABLE users (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  login                text        NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9._@+-]{2,120}$'),
  name                 text        NOT NULL DEFAULT '' CHECK (length(name) <= 80),
  password_hash        text        NOT NULL,
  platform_admin       boolean     NOT NULL DEFAULT false,
  disabled             boolean     NOT NULL DEFAULT false,
  -- Set when an admin gives someone a temporary password.
  must_change_password boolean     NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at      timestamptz
);

-- What a user may do in one workspace (in every one of its sandboxes):
--   viewer  look only
--   editor  build and change audiences, offers, journeys, event types...
--   owner   editor, plus the workspace's settings, websites and members
CREATE TABLE memberships (
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  role         text NOT NULL CHECK (role IN ('viewer', 'editor', 'owner')),
  PRIMARY KEY (user_id, workspace_id)
);

-- One row per change made through the console or its API (every request
-- that isn't a read), with who, where and the outcome. Only ever added to.
CREATE TABLE audit_log (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  user_id        uuid,
  user_login     text        NOT NULL,
  workspace_slug text,
  sandbox        text,
  method         text        NOT NULL,
  path           text        NOT NULL,
  status         integer     NOT NULL,
  detail         text        NOT NULL DEFAULT ''
);
CREATE INDEX audit_log_at ON audit_log (at DESC);
CREATE INDEX audit_log_workspace ON audit_log (workspace_slug, at DESC);

-- Servers keep users and memberships in memory; tell them when these change.
CREATE TRIGGER users_changed AFTER INSERT OR UPDATE OR DELETE ON users FOR EACH STATEMENT EXECUTE FUNCTION notify_spaces_change();
CREATE TRIGGER memberships_changed AFTER INSERT OR UPDATE OR DELETE ON memberships FOR EACH STATEMENT EXECUTE FUNCTION notify_spaces_change();
