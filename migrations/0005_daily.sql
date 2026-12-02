-- Daily Samppl: one sound a day (UTC) that everyone makes a samppl from.
-- Flips are the shared results; fires and reports are per voter, so one
-- person (or one IP, when signed out) counts once. Three reports hide a flip.
CREATE TABLE daily_flips (
  id          TEXT PRIMARY KEY,                 -- 8 random [A-Za-z0-9]
  day         TEXT NOT NULL,                    -- 'YYYY-MM-DD' (UTC)
  song_id     TEXT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  payload     TEXT NOT NULL,                    -- JSON { k, le?, dr?, p, n, l }
  fires       INTEGER NOT NULL DEFAULT 0,
  reports     INTEGER NOT NULL DEFAULT 0,
  hidden      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX daily_flips_day_idx ON daily_flips (day, hidden, fires DESC, created_at DESC);
CREATE INDEX daily_flips_user_idx ON daily_flips (user_id, day);

CREATE TABLE daily_fires (
  flip_id     TEXT NOT NULL REFERENCES daily_flips (id) ON DELETE CASCADE,
  voter       TEXT NOT NULL,                    -- 'u:<user id>' or 'ip:<16 hex of ip hash>'
  day         TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (flip_id, voter)
);
CREATE INDEX daily_fires_voter_idx ON daily_fires (voter, day);

CREATE TABLE daily_reports (
  flip_id     TEXT NOT NULL REFERENCES daily_flips (id) ON DELETE CASCADE,
  reporter    TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (flip_id, reporter)
);

-- Share pages count "N samppls made from this sound": index the sound id inside the payload.
CREATE INDEX shares_song_idx ON shares (json_extract(payload, '$.id'));
