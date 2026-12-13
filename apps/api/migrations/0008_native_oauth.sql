PRAGMA foreign_keys = ON;

CREATE TABLE oauth_authorization_requests (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX oauth_authorization_requests_expires_at
  ON oauth_authorization_requests(expires_at);

CREATE TABLE oauth_authorization_codes (
  token_hash TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX oauth_authorization_codes_expires_at
  ON oauth_authorization_codes(expires_at);

CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  replaced_by_hash TEXT,
  created_at INTEGER NOT NULL,
  used_at INTEGER,
  UNIQUE(family_id, generation)
);

CREATE INDEX oauth_refresh_tokens_family
  ON oauth_refresh_tokens(family_id);
CREATE INDEX oauth_refresh_tokens_user
  ON oauth_refresh_tokens(user_id, client_id);
CREATE INDEX oauth_refresh_tokens_expires_at
  ON oauth_refresh_tokens(expires_at);

CREATE TABLE oauth_access_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX oauth_access_tokens_user
  ON oauth_access_tokens(user_id, client_id);
CREATE INDEX oauth_access_tokens_family
  ON oauth_access_tokens(family_id);
CREATE INDEX oauth_access_tokens_expires_at
  ON oauth_access_tokens(expires_at);
