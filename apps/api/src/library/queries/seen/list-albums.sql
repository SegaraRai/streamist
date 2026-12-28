SELECT id FROM seen_albums WHERE profile_id = :profileId
ORDER BY created_at DESC, id DESC LIMIT :limit OFFSET :offset;
