SELECT track.id, texts.lyrics, coalesce(texts.comment, '') <> '' AS has_comment,
  json_remove(texts.source_tags_json, '$.comment') AS source_tags,
  source.sha256, source.crc32,
  CAST(json_extract(analysis.analysis, '$.signal') AS TEXT) AS signal_json
FROM tracks AS track
JOIN source_files AS source ON source.id = track.source_file_id
LEFT JOIN track_texts AS texts ON texts.track_id = track.id
LEFT JOIN track_analysis AS analysis ON analysis.track_id = track.id
WHERE track.id IN (SELECT value FROM json_each(:idsJson));
