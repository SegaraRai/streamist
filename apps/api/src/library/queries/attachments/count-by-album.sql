SELECT COUNT(*) AS count
FROM attachments
WHERE album_id = :albumId;
