-- Registration goes through single-use links. An invitation may leave the username to the
-- invitee, and the setup link that creates the instance owner is an invitation too, so the
-- bootstrap token never reaches a browser.
CREATE TABLE account_invitations_next (
  token_hash TEXT PRIMARY KEY,
  username TEXT UNIQUE COLLATE NOCASE,
  owner INTEGER NOT NULL DEFAULT 0 CHECK (owner IN (0,1)),
  expires_at INTEGER NOT NULL
);
INSERT INTO account_invitations_next (token_hash, username, expires_at)
  SELECT token_hash, username, expires_at FROM account_invitations;
DROP TABLE account_invitations;
ALTER TABLE account_invitations_next RENAME TO account_invitations;
