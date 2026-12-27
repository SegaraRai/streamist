SELECT source.user_id, source.id AS source_id, users.durable_object_name
FROM upload_sources AS source
JOIN users ON users.id = source.user_id
WHERE source.committed_at IS NULL AND EXISTS (
  SELECT 1 FROM uploads
  WHERE uploads.user_id = source.user_id AND uploads.source_id = source.id
    AND uploads.completed_at < :completedBefore
)
LIMIT 50;
