-- Staff picks on the Daily board: an admin (a username listed in the
-- ADMIN_USERS var) can pick flips; picked flips get a badge and sort first.
ALTER TABLE daily_flips ADD COLUMN pick INTEGER NOT NULL DEFAULT 0;
