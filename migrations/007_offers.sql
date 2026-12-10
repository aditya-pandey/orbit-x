-- Phase 6: offers for personalisation. Adobe equivalent: offers in Offer
-- Decisioning (or experiences in Target), with eligibility by audience and
-- a priority to settle ties.
--
-- An offer belongs to one placement (a spot on a page) and is for one
-- segment, or for everyone when segment_id is NULL (the fallback). When a
-- person qualifies for several, the highest priority wins.

CREATE TABLE offers (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL UNIQUE,
  placement   text        NOT NULL CHECK (placement ~ '^[a-z0-9-]{1,40}$'),
  segment_id  uuid        REFERENCES segments (id) ON DELETE CASCADE,
  priority    integer     NOT NULL,
  headline    text        NOT NULL,
  body        text        NOT NULL,
  cta_label   text        NOT NULL,
  -- Where the button goes: a part of the same page, like "#match".
  cta_target  text        NOT NULL CHECK (cta_target ~ '^#[a-z-]+$'),
  active      boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX offers_placement ON offers (placement) WHERE active;

-- Four starter offers for the homepage banner. Segments are found by name.
INSERT INTO offers (name, placement, segment_id, priority, headline, body, cta_label, cta_target)
SELECT o.name, 'home-banner', s.id, o.priority, o.headline, o.body, o.cta_label, o.cta_target
FROM (VALUES
  ('Join and sit free', 'Clicked but never signed in', 30,
   'Members sit free: join today', 'You''ve been looking at seats. Members book every home match for free.', 'Sign in or join', '#members'),
  ('Season ticket', 'Keen bookers', 20,
   'Season ticket: all 10 home matches', 'You book often. Save the clicks and get every home match in one go.', 'See the next match', '#match'),
  ('Sun cream in the open stand', 'Open-stand fans', 10,
   'Free sun cream in the open stand', 'Sunny Saturday ahead. Pick up a free bottle at the open stand gate.', 'Book an open-stand seat', '#match')
) AS o (name, segment_name, priority, headline, body, cta_label, cta_target)
JOIN segments s ON s.name = o.segment_name;

INSERT INTO offers (name, placement, segment_id, priority, headline, body, cta_label, cta_target) VALUES
  ('Next match', 'home-banner', NULL, 0,
   'Next match: Saturday 10:30', 'Local cricket at our home ground. Seats in the covered and open stands.', 'Book a seat', '#match');
