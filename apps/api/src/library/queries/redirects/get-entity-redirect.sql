SELECT target_id
FROM entity_redirects
WHERE entity_type = :entityType AND source_id = :sourceId;
