SELECT id FROM seen_albums WHERE profile_id = :profileId AND created_at < :before
ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET :offset;
