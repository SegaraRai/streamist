SELECT id, type, revision, updated_at
FROM records
WHERE deleted = 0 AND id IN (SELECT value FROM json_each(:idsJson))
ORDER BY revision, id;
