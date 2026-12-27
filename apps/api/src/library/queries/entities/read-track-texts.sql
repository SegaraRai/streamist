SELECT track_id AS id, comment, lyrics, source_tags_json
FROM track_texts
WHERE track_id IN (SELECT value FROM json_each(:idsJson));
