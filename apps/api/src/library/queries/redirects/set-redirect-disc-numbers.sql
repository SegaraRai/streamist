UPDATE entity_redirects
SET disc_numbers = :discNumbers
WHERE entity_type = 'album' AND source_id = :sourceId;
