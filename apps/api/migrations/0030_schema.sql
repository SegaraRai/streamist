-- The accounts database of v0.11.0. It replaces the migrations 0020 to 0029: a database that has run
-- them already has every table and index here, and one from an earlier release fails on a column that
-- it lacks, so it has to be updated to v0.11.0 first.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  -- A supported language subtag, or 'auto', which follows each device's language.
  locale TEXT NOT NULL DEFAULT 'auto',
  -- The name of the Durable Object that holds the account's library.
  durable_object_name TEXT NOT NULL UNIQUE,
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS single_instance_owner ON users(is_owner) WHERE is_owner = 1;

-- Registration goes through single-use links. An invitation may leave the username to the
-- invitee, and the setup link that creates the instance owner is an invitation too, so the
-- bootstrap token never reaches a browser.
CREATE TABLE IF NOT EXISTS account_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE COLLATE NOCASE,
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL CHECK (json_valid(transports)),
  device_type TEXT NOT NULL,
  backed_up INTEGER NOT NULL CHECK (backed_up IN (0, 1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS passkeys_user_id ON passkeys(user_id);

-- What a passkey signs next. One with an invitation registers the account that it names, one with
-- a user adds a passkey to that account, and one with neither signs in whoever answers it.
CREATE TABLE IF NOT EXISTS auth_challenges (
  id TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL,
  invitation_id TEXT REFERENCES account_invitations(id) ON DELETE CASCADE,
  username TEXT,
  display_name TEXT,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  CHECK (invitation_id IS NULL OR user_id IS NULL),
  CHECK ((invitation_id IS NULL) = (username IS NULL)),
  CHECK ((invitation_id IS NULL) = (display_name IS NULL))
);
CREATE INDEX IF NOT EXISTS auth_challenges_invitation ON auth_challenges(invitation_id);
CREATE INDEX IF NOT EXISTS auth_challenges_user ON auth_challenges(user_id);
CREATE INDEX IF NOT EXISTS auth_challenges_expires_at ON auth_challenges(expires_at);

-- A browser with Device Bound Session Credentials binds its session to a key it cannot export: it
-- trades the long-lived cookie for one that lasts minutes, and renews it by signing a challenge.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Of the current cookie, which changes while the session stays.
  token_hash TEXT NOT NULL UNIQUE,
  -- When the current cookie stops working; NULL while it lasts as long as the session.
  token_expires_at INTEGER,
  user_agent TEXT,
  -- The public key as a JWK with its algorithm, NULL until the browser binds.
  device_key TEXT,
  -- What the browser signs next, single use; NULL once no challenge is open.
  device_challenge TEXT,
  device_challenge_expires_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- Previous session token replaced by the current one. Accepted briefly for in-flight requests
  -- sent before the rotated cookie arrived. NULL until the first rotation.
  previous_token_hash TEXT,
  previous_token_expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS sessions_previous_token_hash ON sessions(previous_token_hash);

-- What is uploaded together and committed as one: the files of an import, or one image or
-- attachment. It is forgotten a while after its commit, when the library alone knows its files.
CREATE TABLE IF NOT EXISTS upload_sources (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  -- NULL until then. One that never is gets discarded after a while, with its stored objects.
  committed_at INTEGER,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;

-- An upload that is given up leaves no row.
CREATE TABLE IF NOT EXISTS uploads (
  source_file_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  -- Of a multipart upload.
  upload_id TEXT,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  -- NULL when the upload did not declare it: the server measures every file itself.
  expected_sha256 TEXT,
  -- What the file is for once it is there, as JSON: the owner of an image, the file that a CUE
  -- sheet cuts, and the attachment that it becomes.
  image_owner TEXT,
  cue_binding TEXT,
  attachment TEXT,
  -- The text encoding a CUE sheet is read in, as the person importing it confirmed. NULL means it
  -- is detected from the bytes.
  text_encoding TEXT,
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  -- NULL while the file is on its way.
  completed_at INTEGER,
  FOREIGN KEY (user_id, source_id) REFERENCES upload_sources(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS uploads_source ON uploads(user_id, source_id);
CREATE INDEX IF NOT EXISTS uploads_pending ON uploads(user_id, last_activity_at) WHERE completed_at IS NULL;

CREATE TABLE IF NOT EXISTS upload_parts (
  source_file_id TEXT NOT NULL REFERENCES uploads(source_file_id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  PRIMARY KEY (source_file_id, part_number)
) WITHOUT ROWID;

-- Short-lived links to ZIP archives of library files. A link is its own credential, so a
-- browser's download manager or the native app can open it without the session or token that
-- made it. Only a hash of the link's token is kept.
CREATE TABLE IF NOT EXISTS media_archive_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id TEXT,
  request TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_archive_links_user ON media_archive_links(user_id);
CREATE INDEX IF NOT EXISTS media_archive_links_expiry ON media_archive_links(expires_at);

-- An app asking an account holder for access. Accepting it adds the code that the app exchanges
-- for its grant, which ends the row, as refusing it does.
CREATE TABLE IF NOT EXISTS oauth_authorizations (
  request_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  state TEXT NOT NULL,
  -- What was asked for, then what the account holder accepted.
  scope TEXT NOT NULL,
  -- What the app or CLI calls the device it runs on, which the consent page suggests as a name.
  device_name TEXT,
  code_hash TEXT UNIQUE,
  -- The name chosen on the consent page, for the grant.
  name TEXT,
  -- Of the request, then of the code.
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_authorizations_user ON oauth_authorizations(user_id);
CREATE INDEX IF NOT EXISTS oauth_authorizations_expires_at ON oauth_authorizations(expires_at);

-- What an app, the CLI or an MCP client holds after its account holder accepted it once. Signing it
-- out deletes the row, and its tokens with it.
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  -- NULL shows the client's own name.
  name TEXT,
  scope TEXT NOT NULL,
  -- DPoP (RFC 9449): the JWK thumbprint of the key its refresh tokens are bound to, NULL for a
  -- client that sent no proof. Renewing a bound grant needs a proof from that key.
  dpop_jkt TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id);

-- A used token stays until it expires: using it again tells that it was copied, and ends the grant.
CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  -- The token it was traded for; NULL for the one in use.
  replaced_by_hash TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_refresh_tokens_grant ON oauth_refresh_tokens(grant_id);
CREATE UNIQUE INDEX IF NOT EXISTS oauth_refresh_tokens_in_use
  ON oauth_refresh_tokens(grant_id) WHERE replaced_by_hash IS NULL;
CREATE INDEX IF NOT EXISTS oauth_refresh_tokens_expires_at ON oauth_refresh_tokens(expires_at);

CREATE TABLE IF NOT EXISTS oauth_access_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_access_tokens_grant ON oauth_access_tokens(grant_id);
CREATE INDEX IF NOT EXISTS oauth_access_tokens_expires_at ON oauth_access_tokens(expires_at);

-- Client ID Metadata Documents: what an MCP client identified by an HTTPS URL says about itself,
-- as last fetched from that URL and validated. A row is reused until it expires, and after that
-- only while the document cannot be fetched.
CREATE TABLE IF NOT EXISTS oauth_client_metadata (
  client_id TEXT PRIMARY KEY NOT NULL,
  -- The name the document claims, or NULL; screens show the URL's host beside it.
  client_name TEXT,
  -- A JSON array of the redirect URIs it registers, all HTTPS or loopback HTTP.
  redirect_uris TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deployment_readiness (
  capability TEXT PRIMARY KEY NOT NULL CHECK (capability IN ('mediaTransform')),
  state TEXT NOT NULL CHECK (state IN ('deploying', 'ready', 'degraded')),
  target_release_id TEXT NOT NULL,
  ready_release_id TEXT,
  message TEXT,
  started_at INTEGER NOT NULL,
  ready_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS deployment_releases (
  component TEXT PRIMARY KEY NOT NULL,
  release_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  deployed_at INTEGER NOT NULL
);

-- Each daily backup, so that the instance owner sees one that failed or never finished. A run
-- without finished_at was stopped before it could record its outcome.
CREATE TABLE IF NOT EXISTS backup_runs (
  generation TEXT PRIMARY KEY NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  -- The libraries written, and why each other one was not.
  libraries INTEGER NOT NULL DEFAULT 0,
  failures TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(failures)),
  -- Why the run stopped before it backed up every library.
  error TEXT
);
CREATE INDEX IF NOT EXISTS backup_runs_started ON backup_runs(started_at);
