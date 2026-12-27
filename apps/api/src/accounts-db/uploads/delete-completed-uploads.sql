DELETE FROM uploads
WHERE user_id = :userId AND source_id = :sourceId AND completed_at IS NOT NULL;
