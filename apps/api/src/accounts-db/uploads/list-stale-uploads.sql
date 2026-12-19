SELECT source_file_id, user_id, object_key, upload_id
FROM uploads
WHERE status = 'pending' AND last_activity_at < :staleBefore
ORDER BY last_activity_at
LIMIT 100;
