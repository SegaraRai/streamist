-- Rebuild the single-slot directory in one D1 migration batch. Preserve
-- cascading children, including multipart checkpoints, before replacing users.
CREATE TABLE users_next (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  durable_object_name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  locale TEXT NOT NULL DEFAULT 'ja-JP',
  is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0,1))
);
INSERT INTO users_next SELECT id,username,display_name,durable_object_name,created_at,updated_at,locale,1 FROM users;

CREATE TABLE saved_passkeys AS SELECT * FROM passkeys;
CREATE TABLE saved_sessions AS SELECT * FROM sessions;
CREATE TABLE saved_auth_challenges AS SELECT * FROM auth_challenges;
CREATE TABLE saved_uploads AS SELECT * FROM uploads;
CREATE TABLE saved_upload_parts AS SELECT * FROM upload_parts;
CREATE TABLE saved_oauth_authorization_requests AS SELECT * FROM oauth_authorization_requests;
CREATE TABLE saved_oauth_authorization_codes AS SELECT * FROM oauth_authorization_codes;
CREATE TABLE saved_oauth_refresh_tokens AS SELECT * FROM oauth_refresh_tokens;
CREATE TABLE saved_oauth_access_tokens AS SELECT * FROM oauth_access_tokens;
DELETE FROM oauth_access_tokens;
DELETE FROM oauth_refresh_tokens;
DELETE FROM oauth_authorization_codes;
DELETE FROM oauth_authorization_requests;
DELETE FROM upload_parts;
DELETE FROM uploads;
DELETE FROM auth_challenges;
DELETE FROM sessions;
DELETE FROM passkeys;
DROP TABLE users;
ALTER TABLE users_next RENAME TO users;
CREATE UNIQUE INDEX single_instance_owner ON users(is_owner) WHERE is_owner = 1;
INSERT INTO passkeys SELECT * FROM saved_passkeys;
DROP TABLE saved_passkeys;
INSERT INTO sessions SELECT * FROM saved_sessions;
DROP TABLE saved_sessions;
INSERT INTO auth_challenges SELECT * FROM saved_auth_challenges;
DROP TABLE saved_auth_challenges;
INSERT INTO uploads SELECT * FROM saved_uploads;
DROP TABLE saved_uploads;
INSERT INTO upload_parts SELECT * FROM saved_upload_parts;
DROP TABLE saved_upload_parts;
INSERT INTO oauth_authorization_requests SELECT * FROM saved_oauth_authorization_requests;
DROP TABLE saved_oauth_authorization_requests;
INSERT INTO oauth_authorization_codes SELECT * FROM saved_oauth_authorization_codes;
DROP TABLE saved_oauth_authorization_codes;
INSERT INTO oauth_refresh_tokens SELECT * FROM saved_oauth_refresh_tokens;
DROP TABLE saved_oauth_refresh_tokens;
INSERT INTO oauth_access_tokens SELECT * FROM saved_oauth_access_tokens;
DROP TABLE saved_oauth_access_tokens;

CREATE TABLE account_invitations (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  expires_at INTEGER NOT NULL
);
ALTER TABLE auth_challenges ADD COLUMN invitation_hash TEXT;
