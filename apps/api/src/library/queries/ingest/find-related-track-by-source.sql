SELECT track.id, track.album_id
FROM source_files AS file
JOIN tracks AS track ON track.source_file_id = file.id
WHERE file.source_id = :sourceId
LIMIT 1;
