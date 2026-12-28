-- The entities themselves, and those that show the name of an artist or the title of an album.
SELECT id FROM records WHERE id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT track_id AS id FROM track_credits WHERE artist_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT album_id AS id FROM album_credits WHERE artist_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT id FROM tracks WHERE album_id IN (SELECT value FROM json_each(:idsJson));
