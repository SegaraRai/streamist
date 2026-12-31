SELECT target_id, disc_numbers
FROM entity_redirects
WHERE entity_type = :entityType AND source_id = :sourceId;
