UPDATE uploads
SET status = 'aborted', aborted_at = :now, last_activity_at = :now
WHERE source_file_id = :sourceFileId AND user_id = :userId AND status = 'pending';
