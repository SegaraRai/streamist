-- Short-lived links to ZIP archives of library files. A link is its own credential, so a
-- browser's download manager or the native app can open it without the session or token that
-- made it. Only a hash of the link's token is kept.
CREATE TABLE media_archive_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id TEXT,
  request TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX media_archive_links_expiry ON media_archive_links(expires_at);
