SELECT DISTINCT source.source_id AS sourceId, source.id AS sourceFileId, track.album_id AS albumId,
      track.id AS trackId, record.revision
FROM job_items AS item
JOIN source_files AS source ON source.id = json_extract(item.payload, '$.sourceFileId')
JOIN tracks AS track ON track.source_file_id = source.id
JOIN records AS record ON record.id = track.id
WHERE item.job_id = :jobId
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
