-- The artists that these albums and tracks credit, and the images and attachments of these entities.
SELECT artist_id AS id FROM track_credits
WHERE track_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT artist_id AS id FROM album_credits
WHERE album_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT id FROM images
WHERE COALESCE(album_id, artist_id, playlist_id) IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT id FROM attachments
WHERE album_id IN (SELECT value FROM json_each(:idsJson));
