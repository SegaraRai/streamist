SELECT change.seq, change.id, record.type, record.deleted
FROM entity_changes AS change
LEFT JOIN records AS record ON record.id = change.id
WHERE change.seq > :after
ORDER BY change.seq
LIMIT :limit;
