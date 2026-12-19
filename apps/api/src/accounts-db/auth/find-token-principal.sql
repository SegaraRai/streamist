SELECT users.id, users.username, users.display_name, users.locale,
       users.created_at, users.updated_at, users.durable_object_name, users.is_owner,
       oauth_access_tokens.scope, oauth_access_tokens.client_id,
       oauth_access_tokens.family_id
FROM oauth_access_tokens
JOIN users ON users.id = oauth_access_tokens.user_id
WHERE oauth_access_tokens.token_hash = :tokenHash
  AND oauth_access_tokens.expires_at > :now
  AND oauth_access_tokens.revoked_at IS NULL;
