INSERT INTO upload_sources (user_id, id)
VALUES (:userId, :sourceId)
ON CONFLICT(user_id, id) DO NOTHING;
