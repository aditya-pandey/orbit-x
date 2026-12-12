-- Fixes: what someone decided to improve, and when they started. The console
-- compares the task before that moment and after it, so a fix is judged by
-- whether work got easier, not by whether something was shipped.
-- Holds no free text and nobody's name.

CREATE TABLE ex_fixes (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  task       text        NOT NULL,
  dimension  text        NOT NULL CHECK (dimension IN ('effort', 'completion', 'speed', 'reliability', 'continuity', 'sentiment', 'inclusion')),
  -- nudge: guide people in the app. process: change the work itself.
  how        text        NOT NULL CHECK (how IN ('nudge', 'process')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz
);
-- One open fix at a time for the same thing.
CREATE UNIQUE INDEX ex_fixes_open ON ex_fixes (task, dimension) WHERE ended_at IS NULL;
