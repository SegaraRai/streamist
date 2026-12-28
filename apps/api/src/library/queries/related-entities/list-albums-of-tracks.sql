SELECT DISTINCT album_id AS id FROM tracks WHERE id IN (SELECT value FROM json_each(:idsJson));
