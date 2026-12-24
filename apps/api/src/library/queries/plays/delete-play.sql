DELETE FROM plays
WHERE profile_id = :profileId AND play_id = :playId
RETURNING started_at;
