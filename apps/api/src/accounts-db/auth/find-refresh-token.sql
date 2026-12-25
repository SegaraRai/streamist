SELECT oauth_refresh_tokens.token_hash, oauth_refresh_tokens.family_id,
       oauth_refresh_tokens.generation, oauth_refresh_tokens.user_id,
       oauth_refresh_tokens.client_id, oauth_refresh_tokens.scope,
       oauth_refresh_tokens.expires_at, oauth_refresh_tokens.revoked_at,
       oauth_refresh_tokens.replaced_by_hash, oauth_grants.dpop_jkt,
       users.is_owner
FROM oauth_refresh_tokens
JOIN users ON users.id = oauth_refresh_tokens.user_id
LEFT JOIN oauth_grants ON oauth_grants.family_id = oauth_refresh_tokens.family_id
WHERE oauth_refresh_tokens.token_hash = :tokenHash;
