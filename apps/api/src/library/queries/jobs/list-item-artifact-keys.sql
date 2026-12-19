SELECT object_key
FROM artifacts
WHERE item_id = :itemId AND object_key IS NOT NULL;
