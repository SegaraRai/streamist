-- The accounts database of the first release. It replaces the migrations 0001 to 0019, and a
-- database that has run them already has every table and index here.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  -- The name of the Durable Object that holds the account's library.
  durable_object_name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  locale TEXT NOT NULL DEFAULT 'ja-JP',
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS single_instance_owner ON users(is_owner) WHERE is_owner = 1;

-- Registration goes through single-use links. An invitation may leave the username to the
-- invitee, and the setup link that creates the instance owner is an invitation too, so the
-- bootstrap token never reaches a browser. The owner lists and revokes links by their id.
CREATE TABLE IF NOT EXISTS account_invitations (
  token_hash TEXT PRIMARY KEY,
  username TEXT UNIQUE COLLATE NOCASE,
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0,1)),
  expires_at INTEGER NOT NULL,
  id TEXT,
  created_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS account_invitations_id ON account_invitations(id);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '[]',
  device_type TEXT NOT NULL,
  backed_up INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT 'Passkey'
);
CREATE INDEX IF NOT EXISTS passkeys_user_id ON passkeys(user_id);

CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('registration', 'authentication')),
  username TEXT,
  display_name TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  invitation_hash TEXT
);
CREATE INDEX IF NOT EXISTS auth_challenges_expires_at ON auth_challenges(expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT,
  id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_id ON sessions(id);
CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS uploads (
  source_file_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  upload_id TEXT,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('audio', 'image', 'cueSheet', 'supplemental')),
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  -- NULL when the upload did not declare it: the server measures every file itself.
  expected_sha256 TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'aborted')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  image_owner TEXT,
  last_activity_at INTEGER NOT NULL DEFAULT 0,
  aborted_at INTEGER,
  cue_binding TEXT,
  -- When the upload's source was committed. A completed upload whose source never is gets
  -- discarded after a while, together with its stored object.
  committed_at INTEGER,
  -- The text encoding a CUE sheet upload is read in, as the person importing it confirmed. NULL
  -- means it is detected from the bytes.
  text_encoding TEXT
);
CREATE INDEX IF NOT EXISTS uploads_user_status ON uploads(user_id, status);
CREATE INDEX IF NOT EXISTS uploads_uncommitted
  ON uploads(status, completed_at) WHERE committed_at IS NULL;

CREATE TABLE IF NOT EXISTS upload_parts (
  source_file_id TEXT NOT NULL REFERENCES uploads(source_file_id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source_file_id, part_number)
);

-- Short-lived links to ZIP archives of library files. A link is its own credential, so a
-- browser's download manager or the native app can open it without the session or token that
-- made it. Only a hash of the link's token is kept.
CREATE TABLE IF NOT EXISTS media_archive_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id TEXT,
  request TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_archive_links_expiry ON media_archive_links(expires_at);

CREATE TABLE IF NOT EXISTS oauth_authorization_requests (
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
CREATE INDEX IF NOT EXISTS oauth_authorization_requests_expires_at
  ON oauth_authorization_requests(expires_at);

CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
  token_hash TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL,
  -- The name chosen on the consent screen, carried to the grant the code starts.
  name TEXT
);
CREATE INDEX IF NOT EXISTS oauth_authorization_codes_expires_at
  ON oauth_authorization_codes(expires_at);

-- One row per OAuth grant: what an app, the CLI or an MCP client holds after its account holder
-- accepted it once. Its tokens share the family id, which is the hash of the authorization code
-- that started it. A NULL name shows the client's own name.
CREATE TABLE IF NOT EXISTS oauth_grants (
  family_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  name TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id);

CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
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
CREATE INDEX IF NOT EXISTS oauth_refresh_tokens_family ON oauth_refresh_tokens(family_id);
CREATE INDEX IF NOT EXISTS oauth_refresh_tokens_user ON oauth_refresh_tokens(user_id, client_id);
CREATE INDEX IF NOT EXISTS oauth_refresh_tokens_expires_at ON oauth_refresh_tokens(expires_at);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_access_tokens_user ON oauth_access_tokens(user_id, client_id);
CREATE INDEX IF NOT EXISTS oauth_access_tokens_family ON oauth_access_tokens(family_id);
CREATE INDEX IF NOT EXISTS oauth_access_tokens_expires_at ON oauth_access_tokens(expires_at);

-- Client ID Metadata Documents: what an MCP client identified by an HTTPS URL says about itself,
-- as last fetched from that URL and validated. A row is reused until it expires, and after that
-- only while the document cannot be fetched.
CREATE TABLE IF NOT EXISTS oauth_client_metadata (
  client_id TEXT PRIMARY KEY,
  -- The name the document claims, or NULL; screens show the URL's host beside it.
  client_name TEXT,
  -- A JSON array of the redirect URIs it registers, all HTTPS or loopback HTTP.
  redirect_uris TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deployment_readiness (
  capability TEXT PRIMARY KEY CHECK (capability IN ('mediaTransform')),
  state TEXT NOT NULL CHECK (state IN ('deploying', 'ready', 'degraded')),
  target_release_id TEXT NOT NULL,
  ready_release_id TEXT,
  message TEXT,
  started_at INTEGER NOT NULL,
  ready_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deployment_releases (
  component TEXT PRIMARY KEY,
  release_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  deployed_at INTEGER NOT NULL
);
