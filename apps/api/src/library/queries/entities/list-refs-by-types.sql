SELECT id, type, revision, updated_at
FROM records
WHERE deleted = 0 AND type IN (SELECT value FROM json_each(:typesJson))
ORDER BY revision, id;
