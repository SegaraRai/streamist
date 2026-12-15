-- Registration links get an id the owner can list and revoke them by, and the time they were
-- made. Existing links were made seven days before they expire.
ALTER TABLE account_invitations ADD COLUMN id TEXT;
ALTER TABLE account_invitations ADD COLUMN created_at INTEGER;

UPDATE account_invitations
   SET id = lower(hex(randomblob(16))),
       created_at = expires_at - 7 * 24 * 60 * 60 * 1000;

CREATE UNIQUE INDEX account_invitations_id ON account_invitations(id);
