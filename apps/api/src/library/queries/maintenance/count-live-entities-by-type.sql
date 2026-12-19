SELECT entity_type, COUNT(*) AS count
FROM entities
WHERE deleted = 0
GROUP BY entity_type;
