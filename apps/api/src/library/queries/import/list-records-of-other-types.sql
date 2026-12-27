SELECT record.id, record.type
FROM json_each(:keysJson) AS entity
JOIN records AS record ON record.id = entity.value ->> 1
WHERE record.type <> entity.value ->> 0;
