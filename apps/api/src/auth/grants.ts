// A grant lives while its family has a refresh token that is neither used up, revoked nor
// expired. Rotation replaces that token on every renewal, so its creation time tells when the
// grant was last in use.

/** Lists the live grants of an account. Binds the user id and the current time. */
export const listGrants = `SELECT g.family_id, g.client_id, g.name, g.created_at,
       MAX(r.created_at) AS last_used_at, MAX(r.expires_at) AS expires_at, MAX(r.scope) AS scope,
       MAX(m.client_name) AS client_name
  FROM oauth_grants g
  JOIN oauth_refresh_tokens r ON r.family_id = g.family_id
  LEFT JOIN oauth_client_metadata m ON m.client_id = g.client_id
 WHERE g.user_id = ?1 AND r.revoked_at IS NULL AND r.replaced_by_hash IS NULL
   AND r.expires_at > ?2
 GROUP BY g.family_id
 ORDER BY last_used_at DESC`;

/** Finds a grant of an account. Binds the family id and the user id. */
export const findGrant = `SELECT family_id FROM oauth_grants WHERE family_id = ? AND user_id = ?`;

/** Names a grant of an account. Binds the name, the family id and the user id. */
export const renameGrant = `UPDATE oauth_grants SET name = ? WHERE family_id = ? AND user_id = ?`;

/** Records the grant an authorization code starts, with the name chosen when it was accepted. */
export const recordGrant = `INSERT INTO oauth_grants (family_id, user_id, client_id, name, created_at)
  SELECT token_hash, user_id, client_id, name, ? FROM oauth_authorization_codes WHERE token_hash = ?`;

/** Forgets grants whose tokens have all expired. */
export const forgetExpiredGrants = `DELETE FROM oauth_grants
  WHERE NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens r WHERE r.family_id = oauth_grants.family_id)`;

export interface GrantRow {
  family_id: string;
  client_id: string;
  name: string | null;
  /** The name a metadata client's document claims, when Streamist keeps that document. */
  client_name: string | null;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  scope: string;
}
