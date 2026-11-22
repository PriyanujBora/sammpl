-- YT-KEYS accounts + saved beats (Cloudflare D1 / SQLite).
-- Apply with: npm run db:migrate:local   (or db:migrate:remote for production)

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  email       TEXT UNIQUE COLLATE NOCASE,
  google_sub  TEXT UNIQUE,
  username    TEXT UNIQUE COLLATE NOCASE,          -- NULL until they pick one
  display     TEXT,                                -- name from Google, used to suggest a username
  created_at  INTEGER NOT NULL
);

-- Only a SHA-256 of each session token is stored; the token lives in an
-- HttpOnly cookie.
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Email sign-in links (hashed, single use, 15 minutes).
CREATE TABLE login_tokens (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL COLLATE NOCASE,
  ip          TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX login_tokens_email_idx ON login_tokens (email, created_at);
CREATE INDEX login_tokens_ip_idx ON login_tokens (ip, created_at);

CREATE TABLE beats (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  video_id    TEXT NOT NULL,
  title       TEXT,
  layout      INTEGER NOT NULL DEFAULT 36,
  length      REAL NOT NULL DEFAULT 0,
  times       TEXT NOT NULL,                       -- JSON array of 36 numbers
  take        TEXT NOT NULL,                       -- encoded key events
  ms          INTEGER NOT NULL DEFAULT 0,
  hits        INTEGER NOT NULL DEFAULT 0,
  parent_id   TEXT,                                -- phase 3: replies
  is_public   INTEGER NOT NULL DEFAULT 0,          -- phase 3: short links
  plays       INTEGER NOT NULL DEFAULT 0,          -- phase 3
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX beats_user_created_idx ON beats (user_id, created_at DESC);
