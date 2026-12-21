INSERT INTO oauth_grants (family_id, user_id, client_id, name, created_at, dpop_jkt)
SELECT token_hash, user_id, client_id, name, :now, :dpopJkt
FROM oauth_authorization_codes
WHERE token_hash = :codeHash;
