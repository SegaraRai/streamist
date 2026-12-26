UPDATE uploads
SET status = 'completed', completed_at = :now,
    -- An attachment takes no commit: left without one, it would be discarded after a while.
    committed_at = CASE WHEN attachment IS NULL THEN committed_at ELSE :now END
WHERE source_file_id = :sourceFileId AND user_id = :userId AND status = 'pending';
