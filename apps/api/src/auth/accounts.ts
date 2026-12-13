// The passkey insert in the same D1 batch fails its foreign key if this
// conditional insert loses a race or the invitation was replaced.
export const registerAccount = `INSERT INTO users
  (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
  SELECT ?, c.username, c.display_name, ?, ?, ?, c.invitation_hash IS NULL
  FROM auth_challenges c
  WHERE c.id = ? AND c.kind = 'registration' AND c.expires_at > ?
    AND ((c.invitation_hash IS NULL AND NOT EXISTS (SELECT 1 FROM users))
      OR EXISTS (SELECT 1 FROM account_invitations i
        WHERE i.token_hash = c.invitation_hash AND i.username = c.username AND i.expires_at > ?))`;
