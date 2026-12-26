SELECT uploads.source_file_id, uploads.user_id, uploads.object_key, uploads.upload_id,
       uploads.attachment, users.durable_object_name
FROM uploads
JOIN users ON users.id = uploads.user_id
WHERE uploads.status = 'pending' AND uploads.last_activity_at < :staleBefore
ORDER BY uploads.last_activity_at
LIMIT 100;
