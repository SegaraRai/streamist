-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT source.source_file_id, source.user_id, source.filename,
      source.blob_object_key AS object_key,
      (json_extract(source.media_info_json, '$.audio') IS NOT NULL) AS source_has_audio_info,
      track.entity_id AS track_id,
      CAST(json_extract(track.payload, '$.cueRange') AS TEXT) AS cue_range_json,
      analysis.algorithm AS algorithm,
      COALESCE(
        source.source_file_id IN (
          SELECT json_extract(command.command, '$.sourceFileId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
            AND json_extract(command.command, '$.inspectPlan.kind') = 'audio'
        ),
        FALSE
      ) AS queued
FROM entities AS track
JOIN source_files AS source
  ON source.source_file_id = json_extract(track.payload, '$.sourceFileId')
JOIN entities AS source_entity
  ON source_entity.entity_type = 'sourceFile'
  AND source_entity.entity_id = source.source_file_id
  AND source_entity.deleted = 0
LEFT JOIN track_analysis AS analysis
  ON analysis.track_id = track.entity_id
WHERE track.entity_type = 'track' AND track.deleted = 0
  AND source.blob_object_key IS NOT NULL
ORDER BY source.source_file_id, track.entity_id;
