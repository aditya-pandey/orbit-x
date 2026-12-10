-- orbit Experience workspace extensions: configurable shift quiet-hour windows
-- and feature toggles (so EX workspaces hide commerce views while storefront
-- tenants can opt in), plus orbit-native pg_notify channel.

ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS shift_windows jsonb NOT NULL DEFAULT '{"A":["06:00","14:30"],"B":["14:00","22:30"],"C":["22:00","06:30"],"G":["08:30","17:15"]}'::jsonb,
  ADD COLUMN IF NOT EXISTS features jsonb NOT NULL DEFAULT '{"commerce":false,"employeeExperience":true}'::jsonb;

CREATE OR REPLACE FUNCTION notify_spaces_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('orbit_spaces', TG_TABLE_NAME);
  RETURN NULL;
END;
$$;
