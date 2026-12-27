SELECT token.grant_id, token.expires_at, token.replaced_by_hash,
       oauth_grants.user_id, oauth_grants.client_id, oauth_grants.scope, oauth_grants.dpop_jkt,
       users.is_owner
FROM oauth_refresh_tokens AS token
JOIN oauth_grants ON oauth_grants.id = token.grant_id
JOIN users ON users.id = oauth_grants.user_id
WHERE token.token_hash = :tokenHash;
