SELECT 1 AS present
FROM records
WHERE id = :entityId AND type = :entityType AND deleted = 0;
