SELECT entity.id, change.seq
FROM seen_entities AS entity JOIN entity_changes AS change ON change.id = entity.id
WHERE entity.profile_id = :profileId AND entity.type = :type;
