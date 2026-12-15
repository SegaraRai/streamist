// Every account comes from a live single-use link: the setup link creates the owner while the
// instance has no accounts, and an invitation creates a member, under its username if it names
// one. The passkey insert in the same D1 batch fails its foreign key if this conditional insert
// loses a race or the link was replaced.
export const registerAccount = `INSERT INTO users
  (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
  SELECT ?, c.username, c.display_name, ?, ?, ?, i.owner
  FROM auth_challenges c
  JOIN account_invitations i ON i.token_hash = c.invitation_hash
  WHERE c.id = ? AND c.kind = 'registration' AND c.expires_at > ? AND i.expires_at > ?
    AND (i.username IS NULL OR i.username = c.username COLLATE NOCASE)
    AND (i.owner = 0 OR NOT EXISTS (SELECT 1 FROM users))`;

/** Looks up a live registration link by the hash of its code. */
export const findInvitation = `SELECT username, owner FROM account_invitations
  WHERE token_hash = ? AND expires_at > ?
    AND (owner = 0 OR NOT EXISTS (SELECT 1 FROM users))`;

/**
 * Replaces the setup link while the instance has no accounts. Binds the code hash and the
 * expiry; changes nothing once an owner exists.
 */
export const replaceSetupInvitation = [
  `DELETE FROM account_invitations WHERE owner = 1`,
  `INSERT INTO account_invitations (token_hash, username, owner, expires_at, id, created_at)
    SELECT ?, NULL, 1, ?, lower(hex(randomblob(16))), CAST(strftime('%s', 'now') AS INTEGER) * 1000
     WHERE NOT EXISTS (SELECT 1 FROM users)`,
] as const;

/** Names the library Durable Object of an account, or null when the account does not exist. */
export async function libraryName(accounts: D1Database, userId: string): Promise<string | null> {
  const row = await accounts
    .prepare("SELECT durable_object_name FROM users WHERE id = ?")
    .bind(userId)
    .first<{ durable_object_name: string }>();
  return row?.durable_object_name ?? null;
}
