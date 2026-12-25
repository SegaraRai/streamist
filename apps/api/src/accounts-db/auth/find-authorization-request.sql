SELECT token_hash, user_id, client_id, redirect_uri, code_challenge, scope, state,
       expires_at, consumed_at, device_name
FROM oauth_authorization_requests
WHERE token_hash = :tokenHash AND user_id = :userId AND expires_at > :now AND consumed_at IS NULL;
