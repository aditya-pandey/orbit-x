-- Who may open one employee's profile. Off for everyone unless a platform
-- admin turns it on for a member of a workspace. Platform admins can always
-- open profiles. Every profile opened is written to audit_log.
-- (Adobe: a permission in a product profile, such as "View profiles".)

ALTER TABLE memberships ADD COLUMN profile_access boolean NOT NULL DEFAULT false;
