DELETE FROM uploads
WHERE source_file_id = :sourceFileId AND user_id = :userId AND completed_at IS NULL
RETURNING source_file_id;
