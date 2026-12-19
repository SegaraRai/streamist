UPDATE uploads
SET status = 'aborted', aborted_at = :now, last_activity_at = :now
WHERE user_id = :userId AND source_id = :sourceId AND status = 'completed';
