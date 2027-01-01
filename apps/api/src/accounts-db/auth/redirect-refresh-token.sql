-- Points a token whose replacement never reached the client at the one issued instead, so that the
-- client can send it once more if that one is lost too.
UPDATE oauth_refresh_tokens
SET replaced_by_hash = :replacedByHash
WHERE token_hash = :tokenHash
  AND EXISTS (SELECT 1 FROM oauth_refresh_tokens WHERE token_hash = :replacedByHash);
