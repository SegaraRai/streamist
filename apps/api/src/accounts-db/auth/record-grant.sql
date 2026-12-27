INSERT INTO oauth_grants (id, user_id, client_id, name, scope, dpop_jkt, created_at)
SELECT :id, user_id, client_id, name, scope, :dpopJkt, :now
FROM oauth_authorizations
WHERE code_hash = :codeHash;
