SELECT users.id, users.username, users.display_name, users.locale,
       users.created_at, users.updated_at, users.durable_object_name, users.is_owner,
       oauth_grants.id AS grant_id, oauth_grants.scope, oauth_grants.client_id
FROM oauth_access_tokens
JOIN oauth_grants ON oauth_grants.id = oauth_access_tokens.grant_id
JOIN users ON users.id = oauth_grants.user_id
WHERE oauth_access_tokens.token_hash = :tokenHash
  AND oauth_access_tokens.expires_at > :now;
