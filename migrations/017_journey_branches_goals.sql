-- Journeys get branches and goals (Adobe: condition activities with paths,
-- and a journey goal / exit criteria).
--
-- Branches: steps can now split into a "yes" and a "no" path, so a run's
-- place is a path through the steps, not a single number. step_key holds it:
-- "3" is the fourth top-level step, "2/yes/0" the first step on the yes path
-- of the branch at step 3. step_index stays as the top-level step.
--
-- Goals: a journey may name an event (goal_event_type). Anyone who does it
-- after starting leaves the journey as "converted".
-- Additive: existing runs keep working (their key is their step number).

ALTER TABLE journeys ADD COLUMN goal_event_type text
  CHECK (goal_event_type ~ '^[a-z0-9._-]{1,80}$');

ALTER TABLE journey_runs ADD COLUMN step_key text NOT NULL DEFAULT '0';
UPDATE journey_runs SET step_key = step_index::text;

ALTER TABLE journey_runs DROP CONSTRAINT journey_runs_status_check;
ALTER TABLE journey_runs ADD CONSTRAINT journey_runs_status_check
  CHECK (status IN ('active', 'completed', 'exited', 'stopped', 'converted'));

ALTER TABLE journey_log ADD COLUMN step_key text NOT NULL DEFAULT '';
UPDATE journey_log SET step_key = step_index::text;

-- The engine looks for active runs of journeys with a goal every few seconds.
CREATE INDEX journey_runs_active_journey ON journey_runs (journey_id) WHERE status = 'active';
