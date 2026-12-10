-- Offer spots become things Facet knows about (Adobe: placements). Before,
-- a placement was only a word typed on each offer; now each one has a name,
-- a plain description and the page it lives on, so the offer wizard can
-- show people where their offer will appear and open that page to preview.
-- Additive: offers keep their placement text; nothing else changes.
CREATE TABLE placements (
  key         text        PRIMARY KEY CHECK (key ~ '^[a-z0-9-]{1,40}$'),
  name        text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text        NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  -- Where to see the spot, e.g. https://example.com/basket. Used for previews.
  page_url    text        CHECK (page_url ~ '^https?://[^\s]{1,300}$'),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Every placement already used by an offer gets a row, named from its key
-- ("home-banner" becomes "Home banner").
INSERT INTO placements (key, name)
SELECT DISTINCT placement, upper(left(replace(placement, '-', ' '), 1)) || substr(replace(placement, '-', ' '), 2)
FROM offers
ON CONFLICT (key) DO NOTHING;
