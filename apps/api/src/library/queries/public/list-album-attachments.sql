SELECT record.id, record.type, record.revision, record.updated_at
FROM attachments AS attachment
JOIN records AS record ON record.id = attachment.id
WHERE attachment.album_id = :albumId
ORDER BY record.revision, record.id;
