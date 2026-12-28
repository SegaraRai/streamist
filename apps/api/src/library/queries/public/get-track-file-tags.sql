SELECT file.tags
FROM tracks AS track
LEFT JOIN source_file_tags AS file ON file.source_file_id = track.source_file_id
WHERE track.id = :trackId;
