SELECT 1 AS present
FROM trash_objects
WHERE object_key = :objectKey
LIMIT 1;
