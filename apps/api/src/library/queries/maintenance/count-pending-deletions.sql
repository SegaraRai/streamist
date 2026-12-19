SELECT COUNT(*) AS count
FROM deletion_outbox
WHERE completed_at IS NULL;
