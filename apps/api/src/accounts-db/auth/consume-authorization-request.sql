UPDATE oauth_authorization_requests
SET consumed_at = :now
WHERE token_hash = :tokenHash AND consumed_at IS NULL;
