SELECT id FROM seen_entities
WHERE profile_id = :profileId AND type = :type AND id IN (SELECT value FROM json_each(:idsJson));
