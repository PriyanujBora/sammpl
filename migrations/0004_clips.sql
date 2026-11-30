-- Sample anything: sounds attached to share links. A recording is stored
-- whole (<= ~30 s); a long file is stored as a "kit" of just the keys'
-- slices. Stored as 22.05 kHz mono WAV, at most ~1.9 MB. The id is a hash of
-- the bytes, so the same sound shared twice is stored once.
CREATE TABLE clips (
  id          TEXT PRIMARY KEY,
  data        BLOB NOT NULL,
  mime        TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
  ip_hash     TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX clips_ip_idx ON clips (ip_hash, created_at);
