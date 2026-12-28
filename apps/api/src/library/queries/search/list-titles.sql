SELECT id, title FROM albums WHERE id IN (SELECT value FROM json_each(:idsJson))
UNION ALL SELECT id, name AS title FROM artists WHERE id IN (SELECT value FROM json_each(:idsJson))
UNION ALL SELECT id, title FROM playlists WHERE id IN (SELECT value FROM json_each(:idsJson))
UNION ALL SELECT id, title FROM tracks WHERE id IN (SELECT value FROM json_each(:idsJson));
