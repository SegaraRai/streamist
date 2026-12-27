SELECT artist_id AS id FROM album_credits
WHERE album_id IN (SELECT value FROM json_each(:ownerIds))
UNION
SELECT artist_id AS id FROM track_credits
WHERE track_id IN (SELECT value FROM json_each(:ownerIds));
