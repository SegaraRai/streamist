-- The first files that are not queued yet, with a row for each of their tracks.
-- What is queued does not depend on the row, so the commands are read once, not for every row.
WITH waiting AS (
  SELECT source.id, source.filename, source.object_key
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
    )
    AND source.id NOT IN (
      SELECT json_extract(command.command, '$.sourceFileId')
      FROM job_items AS item
      JOIN job_commands AS command ON command.item_id = item.item_id
      WHERE item.status IN ('pending', 'running')
        AND json_extract(command.command, '$.inspectPlan.kind') = 'audio'
    )
  ORDER BY source.id
  LIMIT :limit
)
SELECT waiting.id AS source_file_id, waiting.filename, waiting.object_key,
  track.id AS track_id, track.cue_range_json
FROM waiting
JOIN tracks AS track ON track.source_file_id = waiting.id
ORDER BY waiting.id, track.id;
