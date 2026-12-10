-- Phase 7: journeys. Adobe equivalent: Journey Optimizer.
-- A journey starts when a person enters an audience (segment) and takes
-- them through steps over time: wait, check, show an offer, send a message.
--
-- journeys       what people write: the starting audience and the steps
-- journey_runs   one person's trip through one journey
-- journey_log    what happened at each step (an audit trail)
-- journey_offers offers a journey has put in front of a person, which
--                Facet Decide shows ahead of its normal priority order
-- These are worked-out data and may change; the events table still never does.

CREATE TABLE journeys (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text        NOT NULL UNIQUE,
  description      text        NOT NULL DEFAULT '',
  status           text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'stopped')),
  entry_segment_id uuid        NOT NULL REFERENCES segments (id) ON DELETE CASCADE,
  -- [step, ...]: checked by the API (src/journeys.ts) before saving.
  steps            jsonb       NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  published_at     timestamptz,
  stopped_at       timestamptz
);

CREATE TABLE journey_runs (
  id              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  journey_id      uuid        NOT NULL REFERENCES journeys (id) ON DELETE CASCADE,
  -- The person as they were when they entered (a member number, or a visitor
  -- ID for an unknown visitor). Checks look up who they are now.
  person_id       text        NOT NULL,
  is_test         boolean     NOT NULL,
  step_index      integer     NOT NULL DEFAULT 0,   -- the step they are at (or left at)
  status          text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'exited', 'stopped')),
  entered_at      timestamptz NOT NULL DEFAULT now(),
  step_started_at timestamptz NOT NULL DEFAULT now(),
  next_run_at     timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz
);

-- At most one active run per person per journey.
CREATE UNIQUE INDEX journey_runs_active ON journey_runs (journey_id, person_id) WHERE status = 'active';
-- The engine asks "which runs are due?" every few seconds.
CREATE INDEX journey_runs_due ON journey_runs (next_run_at) WHERE status = 'active';

CREATE TABLE journey_log (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     bigint      NOT NULL REFERENCES journey_runs (id) ON DELETE CASCADE,
  step_index integer     NOT NULL,
  outcome    text        NOT NULL,   -- e.g. "waited", "passed", "left", "offer shown", "message"
  detail     text        NOT NULL DEFAULT '',
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX journey_log_run ON journey_log (run_id);

CREATE TABLE journey_offers (
  id        bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id    bigint      NOT NULL REFERENCES journey_runs (id) ON DELETE CASCADE,
  person_id text        NOT NULL,
  offer_id  uuid        NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at   timestamptz NOT NULL
);
CREATE INDEX journey_offers_person ON journey_offers (person_id, ends_at);

-- The starter journey, as a draft: publish it from Facet Journeys.
INSERT INTO journeys (name, description, entry_segment_id, steps)
SELECT 'Win back clickers',
       'People who clicked book but never signed in: wait a day, and if they still haven''t signed in, show them the members offer for a week.',
       s.id,
       jsonb_build_array(
         jsonb_build_object('kind', 'wait', 'amount', 1, 'unit', 'days'),
         jsonb_build_object('kind', 'check', 'test', 'is_member', 'expect', false),
         jsonb_build_object('kind', 'show_offer', 'offerId', o.id, 'days', 7)
       )
FROM segments s, offers o
WHERE s.name = 'Clicked but never signed in' AND o.name = 'Join and sit free';
