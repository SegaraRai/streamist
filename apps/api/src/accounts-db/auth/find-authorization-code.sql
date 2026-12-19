SELECT token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
       expires_at, consumed_at
FROM oauth_authorization_codes
WHERE token_hash = :tokenHash;
