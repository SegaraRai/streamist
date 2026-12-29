DELETE FROM sessions
WHERE token_hash = :tokenHash OR previous_token_hash = :tokenHash
RETURNING user_id;
