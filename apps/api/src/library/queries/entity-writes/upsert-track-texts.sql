INSERT INTO track_texts(track_id, comment, lyrics, source_tags_json)
VALUES (:trackId, :comment, :lyrics, :sourceTagsJson)
ON CONFLICT(track_id) DO UPDATE SET
  comment = excluded.comment,
  lyrics = excluded.lyrics,
  source_tags_json = excluded.source_tags_json;
