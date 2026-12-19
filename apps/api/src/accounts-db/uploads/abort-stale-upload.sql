UPDATE uploads
SET status = 'aborted', aborted_at = :now, last_activity_at = :now
WHERE source_file_id = :sourceFileId AND status = 'pending'
RETURNING source_file_id;
