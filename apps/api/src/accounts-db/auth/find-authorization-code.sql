SELECT user_id, client_id, redirect_uri, code_challenge, scope
FROM oauth_authorizations
WHERE code_hash = :codeHash AND expires_at > :now;
