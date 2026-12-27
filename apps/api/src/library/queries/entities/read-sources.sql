SELECT id, kind, filename, created_at
FROM sources
WHERE id IN (SELECT value FROM json_each(:idsJson));
