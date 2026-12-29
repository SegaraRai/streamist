-- Playback persistence schema: each profile's last queue (for offline fallback) and unsent play
-- history entries (`open = 1` indicates an in-progress play).
CREATE TABLE player (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (account, profile)
) WITHOUT ROWID;
CREATE TABLE play (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  id TEXT NOT NULL,
  open INTEGER NOT NULL,
  play TEXT NOT NULL,
  PRIMARY KEY (account, profile, id)
) WITHOUT ROWID;
