UPDATE uploads
SET completed_at = :now
WHERE source_file_id = :sourceFileId AND user_id = :userId AND completed_at IS NULL;
