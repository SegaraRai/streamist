SELECT DISTINCT uploads.user_id, uploads.source_id, users.durable_object_name
FROM uploads
JOIN users ON users.id = uploads.user_id
WHERE uploads.status = 'completed' AND uploads.committed_at IS NULL
  AND uploads.completed_at < :completedBefore
LIMIT 50;
