SELECT id, title FROM playlists WHERE id IN (SELECT value FROM json_each(:idsJson));
