-- What is queued does not depend on the row, so the commands are read once, not for every row.
SELECT source.id AS source_file_id, source.filename, source.object_key,
      (json_extract(source.media_info_json, '$.audio') IS NOT NULL) AS source_has_audio_info,
      track.id AS track_id, track.cue_range_json, analysis.algorithm AS algorithm,
      COALESCE(
        source.id IN (
          SELECT json_extract(command.command, '$.sourceFileId')
          FROM job_items AS item
          JOIN job_commands AS command ON command.item_id = item.item_id
          WHERE item.status IN ('pending', 'running')
            AND json_extract(command.command, '$.inspectPlan.kind') = 'audio'
        ),
        FALSE
      ) AS queued
FROM tracks AS track
JOIN source_files AS source ON source.id = track.source_file_id
LEFT JOIN track_analysis AS analysis ON analysis.track_id = track.id
WHERE source.object_key IS NOT NULL
ORDER BY source.id, track.id;
