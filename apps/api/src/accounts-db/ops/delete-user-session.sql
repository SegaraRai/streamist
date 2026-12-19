DELETE FROM sessions
WHERE id = :sessionId AND user_id = :userId
RETURNING token_hash;
