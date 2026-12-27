SELECT track.id
FROM source_files AS audio
JOIN tracks AS track ON track.source_file_id = audio.id
WHERE audio.cue_sheet_file_id = :sourceFileId;
