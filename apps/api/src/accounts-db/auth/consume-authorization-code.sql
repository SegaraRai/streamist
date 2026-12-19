UPDATE oauth_authorization_codes
SET consumed_at = :now
WHERE token_hash = :tokenHash AND consumed_at IS NULL;
