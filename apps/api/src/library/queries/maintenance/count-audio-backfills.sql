SELECT COUNT(*) AS count
FROM source_files AS source
WHERE source.object_key IS NOT NULL
  AND EXISTS (SELECT 1 FROM tracks WHERE tracks.source_file_id = source.id)
  AND (
    json_extract(source.media_info_json, '$.audio') IS NULL
    OR EXISTS (
      SELECT 1
      FROM tracks AS made
      LEFT JOIN track_analysis AS analysis ON analysis.track_id = made.id
      WHERE made.source_file_id = source.id AND analysis.algorithm IS NOT :algorithm
    )
  );
