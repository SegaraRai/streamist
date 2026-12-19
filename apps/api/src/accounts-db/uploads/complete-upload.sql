UPDATE uploads
SET status = 'completed', completed_at = :now
WHERE source_file_id = :sourceFileId AND user_id = :userId AND status = 'pending';
