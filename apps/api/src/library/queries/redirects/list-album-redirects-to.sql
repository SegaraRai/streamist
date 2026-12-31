SELECT source_id, disc_numbers
FROM entity_redirects
WHERE entity_type = 'album' AND target_id = :targetId;
