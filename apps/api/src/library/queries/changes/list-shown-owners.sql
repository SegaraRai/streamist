SELECT COALESCE(album_id, artist_id, playlist_id) AS id
FROM images
WHERE id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT album_id AS id
FROM attachments
WHERE id IN (SELECT value FROM json_each(:idsJson));
