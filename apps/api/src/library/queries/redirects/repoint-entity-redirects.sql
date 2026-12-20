UPDATE entity_redirects
SET target_id = :targetId
WHERE entity_type = :entityType AND target_id = :sourceId;
