SELECT track_id AS id, lyrics, coalesce(comment, '') <> '' AS has_comment,
  json_remove(source_tags_json, '$.comment') AS source_tags
FROM track_texts
WHERE track_id IN (SELECT value FROM json_each(:idsJson));
