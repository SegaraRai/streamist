-- CROSS JOIN keeps the job lookup first. Matching JSON expressions preserve the track index.
SELECT DISTINCT source.source_id AS sourceId, source.source_file_id AS sourceFileId,
      json_extract(track.payload, '$.albumId') AS albumId,
      track.entity_id AS trackId, track.revision AS revision
FROM job_items AS item
JOIN source_files AS source
  ON source.source_file_id = json_extract(item.payload, '$.sourceFileId')
JOIN entities AS original
  ON original.entity_type = 'sourceFile' AND original.deleted = 0
  AND original.entity_id = source.source_file_id
CROSS JOIN entities AS track
  ON track.entity_type = 'track' AND track.deleted = 0
  AND json_extract(track.payload, '$.sourceFileId') = json_extract(item.payload, '$.sourceFileId')
WHERE item.job_id = :jobId
ORDER BY albumId, json_extract(track.payload, '$.discNumber'),
         json_extract(track.payload, '$.trackNumber'), trackId;
