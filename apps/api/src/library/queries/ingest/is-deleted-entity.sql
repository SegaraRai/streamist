SELECT 1 AS deleted
FROM records
WHERE id = :id AND type = :type AND deleted = 1;
