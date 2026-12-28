SELECT artist_id AS id FROM album_credits WHERE album_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT tag_id AS id FROM album_tags WHERE album_id IN (SELECT value FROM json_each(:idsJson));
