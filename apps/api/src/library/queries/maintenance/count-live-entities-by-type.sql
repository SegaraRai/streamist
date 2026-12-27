SELECT type AS entity_type, COUNT(*) AS count
FROM records
WHERE deleted = 0
GROUP BY type;
