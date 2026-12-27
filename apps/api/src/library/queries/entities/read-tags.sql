SELECT id, name, created_at
FROM tags
WHERE id IN (SELECT value FROM json_each(:idsJson));
