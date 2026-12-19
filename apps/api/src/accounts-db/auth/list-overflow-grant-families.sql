SELECT family_id, MAX(created_at) AS latest
FROM oauth_refresh_tokens
WHERE user_id = :userId AND revoked_at IS NULL AND expires_at > :now
GROUP BY family_id
ORDER BY latest DESC
LIMIT -1 OFFSET :offset;
