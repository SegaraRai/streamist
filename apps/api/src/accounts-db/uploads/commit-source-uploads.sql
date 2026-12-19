UPDATE uploads
SET committed_at = :now
WHERE user_id = :userId AND source_id = :sourceId AND status = 'completed' AND committed_at IS NULL;
