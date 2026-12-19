UPDATE uploads
SET last_activity_at = :now
WHERE source_file_id = :sourceFileId AND user_id = :userId;
