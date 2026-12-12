-- Views saved in Explore: a name and the page address that rebuilds the
-- table (rows, breakdowns, metrics, filters, dates). Anyone in the workspace
-- can open one; it holds settings, never results or people.
-- (Adobe: a saved project in Analysis Workspace.)

CREATE TABLE ex_views (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- The query string of /app/explore, without the leading "?".
  query      text        NOT NULL CHECK (length(query) BETWEEN 1 AND 2000),
  created_by text        NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
