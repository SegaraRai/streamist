-- One row per OAuth grant: what an app, the CLI or an MCP client holds after its account holder
-- accepted it once. Its tokens share the family id, which is the hash of the authorization code
-- that started it. A NULL name shows the client's own name.
CREATE TABLE oauth_grants (
  family_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  name TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX oauth_grants_user ON oauth_grants(user_id);

-- The name chosen on the consent screen, carried to the grant the code starts.
ALTER TABLE oauth_authorization_codes ADD COLUMN name TEXT;

INSERT INTO oauth_grants (family_id, user_id, client_id, name, created_at)
  SELECT family_id, user_id, client_id, NULL, MIN(created_at)
    FROM oauth_refresh_tokens
   GROUP BY family_id;
