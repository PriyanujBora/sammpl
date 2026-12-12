-- A saved samppl's extras as one JSON object: the build (st: lanes, patterns,
-- sections, song, drums) and per-key effects on own sounds (kf). The Worker
-- validates both; old rows keep NULL and load exactly as before.
ALTER TABLE beats ADD COLUMN extra TEXT;
