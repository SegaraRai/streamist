DELETE FROM plays
WHERE profile_id = :profileId AND started_at >= :since;
