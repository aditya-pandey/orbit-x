-- Segments saved in Explore: a name and the conditions it filters by, such as
-- "Worker type is Shopfloor and Shift is B or C". They filter task runs in
-- Explore; they never list the people in them.
-- (Adobe: a segment in Customer Journey Analytics.)

CREATE TABLE ex_segments (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- [{ "by": "persona", "values": ["shopfloor"] }, ...]
  rules      jsonb       NOT NULL,
  created_by text        NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
