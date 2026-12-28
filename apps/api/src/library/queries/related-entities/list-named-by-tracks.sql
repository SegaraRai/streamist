SELECT artist_id AS id FROM track_credits WHERE track_id IN (SELECT value FROM json_each(:idsJson))
UNION
SELECT tag_id AS id FROM track_tags WHERE track_id IN (SELECT value FROM json_each(:idsJson));
