INSERT INTO oauth_grants (family_id, user_id, client_id, name, created_at)
SELECT token_hash, user_id, client_id, name, :now
FROM oauth_authorization_codes
WHERE token_hash = :codeHash;
