SELECT entity.id
FROM seen_entities AS entity JOIN records AS record ON record.id = entity.id
WHERE entity.profile_id = :profileId AND entity.type = :type
ORDER BY record.updated_at DESC, entity.id DESC LIMIT :limit OFFSET :offset;
