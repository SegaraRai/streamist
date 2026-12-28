SELECT id FROM seen_entities
WHERE profile_id = :profileId AND type = :type AND id > :after
ORDER BY id LIMIT :limit;
