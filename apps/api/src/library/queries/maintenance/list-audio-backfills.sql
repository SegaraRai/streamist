SELECT source.source_file_id, source.user_id, source.filename,
      source.blob_object_key AS object_key,
      (json_extract(source.media_info_json, '$.audio') IS NOT NULL) AS source_has_audio_info,
      track.entity_id AS track_id,
      CAST(json_extract(track.payload, '$.cueRange') AS TEXT) AS cue_range_json,
      analysis.algorithm AS algorithm,
      EXISTS (
        SELECT 1 FROM job_commands AS command
          JOIN job_items AS item ON item.item_id = command.item_id
         WHERE item.status IN ('pending', 'running')
           AND json_extract(command.command, '$.inspectPlan.kind') = 'audio'
           AND json_extract(command.command, '$.sourceFileId') = source.source_file_id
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
