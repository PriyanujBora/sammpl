-- Short share links: /b/<id> points at a saved layout (+ beat). Anyone can
-- create one; the id comes from a hash of the content (+ the sharer), so the
-- same beat shared twice gets the same link. IPs are stored only as a hash,
-- for rate limiting.
CREATE TABLE shares (
  id          TEXT PRIMARY KEY,
  payload     TEXT NOT NULL,
  user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
  ip_hash     TEXT,
  created_at  INTEGER NOT NULL,
  views       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX shares_ip_idx ON shares (ip_hash, created_at);

-- Saved items can now be a beat or just a key layout ("keys").
ALTER TABLE beats ADD COLUMN kind TEXT NOT NULL DEFAULT 'beat';
