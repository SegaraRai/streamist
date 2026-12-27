-- Rebuilds every table: keys are never NULL, rows are named by an ID that stays, and what several
-- rows repeated is kept once. All of them move at once, as dropping a table deletes the rows of
-- others that refer to it: the old ones step aside, and are dropped children first.
ALTER TABLE users RENAME TO old_users;
ALTER TABLE account_invitations RENAME TO old_account_invitations;
ALTER TABLE passkeys RENAME TO old_passkeys;
ALTER TABLE auth_challenges RENAME TO old_auth_challenges;
ALTER TABLE sessions RENAME TO old_sessions;
ALTER TABLE uploads RENAME TO old_uploads;
ALTER TABLE upload_parts RENAME TO old_upload_parts;
ALTER TABLE media_archive_links RENAME TO old_media_archive_links;
ALTER TABLE oauth_grants RENAME TO old_oauth_grants;
ALTER TABLE oauth_refresh_tokens RENAME TO old_oauth_refresh_tokens;
ALTER TABLE oauth_access_tokens RENAME TO old_oauth_access_tokens;
ALTER TABLE oauth_client_metadata RENAME TO old_oauth_client_metadata;
ALTER TABLE deployment_readiness RENAME TO old_deployment_readiness;
ALTER TABLE deployment_releases RENAME TO old_deployment_releases;
ALTER TABLE backup_runs RENAME TO old_backup_runs;

-- An index keeps its name when its table is renamed.
DROP INDEX IF EXISTS single_instance_owner;
DROP INDEX IF EXISTS passkeys_user_id;
DROP INDEX IF EXISTS auth_challenges_expires_at;
DROP INDEX IF EXISTS sessions_user_id;
DROP INDEX IF EXISTS sessions_expires_at;
DROP INDEX IF EXISTS uploads_source;
DROP INDEX IF EXISTS media_archive_links_expiry;
DROP INDEX IF EXISTS oauth_grants_user;
DROP INDEX IF EXISTS oauth_refresh_tokens_expires_at;
DROP INDEX IF EXISTS oauth_access_tokens_expires_at;
DROP INDEX IF EXISTS backup_runs_started;

CREATE TABLE users (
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
CREATE UNIQUE INDEX single_instance_owner ON users(is_owner) WHERE is_owner = 1;

-- Registration goes through single-use links. An invitation may leave the username to the
-- invitee, and the setup link that creates the instance owner is an invitation too, so the
-- bootstrap token never reaches a browser.
CREATE TABLE account_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE COLLATE NOCASE,
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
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
CREATE INDEX passkeys_user_id ON passkeys(user_id);

-- What a passkey signs next. One with an invitation registers the account that it names, one with
-- a user adds a passkey to that account, and one with neither signs in whoever answers it.
CREATE TABLE auth_challenges (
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
CREATE INDEX auth_challenges_invitation ON auth_challenges(invitation_id);
CREATE INDEX auth_challenges_user ON auth_challenges(user_id);
CREATE INDEX auth_challenges_expires_at ON auth_challenges(expires_at);

-- A browser with Device Bound Session Credentials binds its session to a key it cannot export: it
-- trades the long-lived cookie for one that lasts minutes, and renews it by signing a challenge.
CREATE TABLE sessions (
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
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user_id ON sessions(user_id);
CREATE INDEX sessions_expires_at ON sessions(expires_at);

-- What is uploaded together and committed as one: the files of an import, or one image or
-- attachment. It is forgotten a while after its commit, when the library alone knows its files.
CREATE TABLE upload_sources (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  -- NULL until then. One that never is gets discarded after a while, with its stored objects.
  committed_at INTEGER,
  PRIMARY KEY (user_id, id)
) WITHOUT ROWID;

-- An upload that is given up leaves no row.
CREATE TABLE uploads (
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
CREATE INDEX uploads_source ON uploads(user_id, source_id);
CREATE INDEX uploads_pending ON uploads(user_id, last_activity_at) WHERE completed_at IS NULL;

CREATE TABLE upload_parts (
  source_file_id TEXT NOT NULL REFERENCES uploads(source_file_id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  PRIMARY KEY (source_file_id, part_number)
) WITHOUT ROWID;

-- Short-lived links to ZIP archives of library files. A link is its own credential, so a
-- browser's download manager or the native app can open it without the session or token that
-- made it. Only a hash of the link's token is kept.
CREATE TABLE media_archive_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id TEXT,
  request TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX media_archive_links_user ON media_archive_links(user_id);
CREATE INDEX media_archive_links_expiry ON media_archive_links(expires_at);

-- An app asking an account holder for access. Accepting it adds the code that the app exchanges
-- for its grant, which ends the row, as refusing it does.
CREATE TABLE oauth_authorizations (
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
CREATE INDEX oauth_authorizations_user ON oauth_authorizations(user_id);
CREATE INDEX oauth_authorizations_expires_at ON oauth_authorizations(expires_at);

-- What an app, the CLI or an MCP client holds after its account holder accepted it once. Signing it
-- out deletes the row, and its tokens with it.
CREATE TABLE oauth_grants (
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
CREATE INDEX oauth_grants_user ON oauth_grants(user_id);

-- A used token stays until it expires: using it again tells that it was copied, and ends the grant.
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  -- The token it was traded for; NULL for the one in use.
  replaced_by_hash TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_refresh_tokens_grant ON oauth_refresh_tokens(grant_id);
CREATE UNIQUE INDEX oauth_refresh_tokens_in_use
  ON oauth_refresh_tokens(grant_id) WHERE replaced_by_hash IS NULL;
CREATE INDEX oauth_refresh_tokens_expires_at ON oauth_refresh_tokens(expires_at);

CREATE TABLE oauth_access_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_access_tokens_grant ON oauth_access_tokens(grant_id);
CREATE INDEX oauth_access_tokens_expires_at ON oauth_access_tokens(expires_at);

-- Client ID Metadata Documents: what an MCP client identified by an HTTPS URL says about itself,
-- as last fetched from that URL and validated. A row is reused until it expires, and after that
-- only while the document cannot be fetched.
CREATE TABLE oauth_client_metadata (
  client_id TEXT PRIMARY KEY NOT NULL,
  -- The name the document claims, or NULL; screens show the URL's host beside it.
  client_name TEXT,
  -- A JSON array of the redirect URIs it registers, all HTTPS or loopback HTTP.
  redirect_uris TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE deployment_readiness (
  capability TEXT PRIMARY KEY NOT NULL CHECK (capability IN ('mediaTransform')),
  state TEXT NOT NULL CHECK (state IN ('deploying', 'ready', 'degraded')),
  target_release_id TEXT NOT NULL,
  ready_release_id TEXT,
  message TEXT,
  started_at INTEGER NOT NULL,
  ready_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE deployment_releases (
  component TEXT PRIMARY KEY NOT NULL,
  release_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  deployed_at INTEGER NOT NULL
);

-- Each daily backup, so that the instance owner sees one that failed or never finished. A run
-- without finished_at was stopped before it could record its outcome.
CREATE TABLE backup_runs (
  generation TEXT PRIMARY KEY NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  -- The libraries written, and why each other one was not.
  libraries INTEGER NOT NULL DEFAULT 0,
  failures TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(failures)),
  -- Why the run stopped before it backed up every library.
  error TEXT
);
CREATE INDEX backup_runs_started ON backup_runs(started_at);

-- Challenges, authorization requests and codes last minutes, and are not moved: someone in the
-- middle of signing in or connecting an app starts again.
INSERT INTO users
  (id, username, display_name, locale, durable_object_name, is_owner, created_at, updated_at)
SELECT id, username, display_name, locale, durable_object_name, is_owner, created_at, updated_at
FROM old_users;

INSERT INTO account_invitations (id, token_hash, username, owner, created_at, expires_at)
SELECT COALESCE(id, lower(hex(randomblob(16)))), token_hash, username, owner,
  COALESCE(created_at, 0), expires_at
FROM old_account_invitations;

INSERT INTO passkeys
  (id, user_id, name, public_key, counter, transports, device_type, backed_up, created_at)
SELECT id, user_id, name, public_key, counter, transports, device_type, backed_up <> 0, created_at
FROM old_passkeys;

-- A session without an ID, from before they had one, signs nobody in.
INSERT INTO sessions
  (id, user_id, token_hash, token_expires_at, user_agent, device_key, device_challenge,
   device_challenge_expires_at, created_at, last_seen_at, expires_at)
SELECT id, user_id, token_hash, token_expires_at, user_agent, device_key, device_challenge,
  device_challenge_expires_at, created_at, last_seen_at, expires_at
FROM old_sessions
WHERE id IS NOT NULL;

INSERT INTO upload_sources (user_id, id, committed_at)
SELECT user_id, source_id, MAX(committed_at)
FROM old_uploads
WHERE status <> 'aborted'
GROUP BY user_id, source_id;

INSERT INTO uploads
  (source_file_id, user_id, source_id, object_key, upload_id, filename, kind, media_type, byte_size,
   expected_sha256, image_owner, cue_binding, attachment, text_encoding, created_at,
   last_activity_at, completed_at)
SELECT source_file_id, user_id, source_id, object_key, upload_id, filename, kind, media_type,
  byte_size, expected_sha256, image_owner, cue_binding, attachment, text_encoding, created_at,
  last_activity_at, CASE status WHEN 'completed' THEN COALESCE(completed_at, created_at) END
FROM old_uploads
WHERE status <> 'aborted';

INSERT INTO upload_parts (source_file_id, part_number, etag, byte_size)
SELECT source_file_id, part_number, etag, byte_size
FROM old_upload_parts
WHERE source_file_id IN (SELECT source_file_id FROM uploads);

INSERT INTO media_archive_links (token_hash, user_id, profile_id, request, expires_at)
SELECT token_hash, user_id, profile_id, request, expires_at
FROM old_media_archive_links;

-- A grant is as its token in use says, and one without such a token was signed out. SQLite takes
-- the other columns from the row that has the highest generation.
INSERT INTO oauth_grants (id, user_id, client_id, name, scope, dpop_jkt, created_at)
SELECT id, user_id, client_id, name, scope, dpop_jkt, created_at
FROM (
  SELECT token.family_id AS id, token.user_id, token.client_id, old.name, token.scope,
    old.dpop_jkt, COALESCE(old.created_at, token.created_at) AS created_at,
    MAX(token.generation) AS generation
  FROM old_oauth_refresh_tokens AS token
  LEFT JOIN old_oauth_grants AS old ON old.family_id = token.family_id
  WHERE token.revoked_at IS NULL AND token.replaced_by_hash IS NULL
  GROUP BY token.family_id
);

INSERT INTO oauth_refresh_tokens (token_hash, grant_id, replaced_by_hash, created_at, expires_at)
SELECT token.token_hash, token.family_id, token.replaced_by_hash, token.created_at, token.expires_at
FROM old_oauth_refresh_tokens AS token
JOIN oauth_grants ON oauth_grants.id = token.family_id
WHERE token.replaced_by_hash IS NOT NULL
  OR token.generation = (
    SELECT MAX(generation)
    FROM old_oauth_refresh_tokens
    WHERE family_id = token.family_id AND revoked_at IS NULL AND replaced_by_hash IS NULL
  );

INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at)
SELECT token_hash, family_id, expires_at
FROM old_oauth_access_tokens
WHERE revoked_at IS NULL AND family_id IN (SELECT id FROM oauth_grants);

INSERT INTO oauth_client_metadata (client_id, client_name, redirect_uris, expires_at)
SELECT client_id, client_name, redirect_uris, expires_at
FROM old_oauth_client_metadata;

INSERT INTO deployment_readiness
  (capability, state, target_release_id, ready_release_id, message, started_at, ready_at, updated_at)
SELECT capability, state, target_release_id, ready_release_id, message, started_at, ready_at,
  updated_at
FROM old_deployment_readiness;

INSERT INTO deployment_releases (component, release_id, deployment_id, deployed_at)
SELECT component, release_id, deployment_id, deployed_at
FROM old_deployment_releases;

INSERT INTO backup_runs (generation, started_at, finished_at, libraries, failures, error)
SELECT generation, started_at, finished_at, libraries, failures, error
FROM old_backup_runs;

DROP TABLE old_upload_parts;
DROP TABLE old_uploads;
DROP TABLE old_passkeys;
DROP TABLE old_auth_challenges;
DROP TABLE old_sessions;
DROP TABLE old_account_invitations;
DROP TABLE old_media_archive_links;
DROP TABLE oauth_authorization_requests;
DROP TABLE oauth_authorization_codes;
DROP TABLE old_oauth_access_tokens;
DROP TABLE old_oauth_refresh_tokens;
DROP TABLE old_oauth_grants;
DROP TABLE old_oauth_client_metadata;
DROP TABLE old_deployment_readiness;
DROP TABLE old_deployment_releases;
DROP TABLE old_backup_runs;
DROP TABLE old_users;
