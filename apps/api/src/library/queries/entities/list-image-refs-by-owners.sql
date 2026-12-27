SELECT record.id, record.type, record.revision, record.updated_at
FROM images AS image
JOIN records AS record ON record.id = image.id
WHERE COALESCE(image.album_id, image.artist_id, image.playlist_id)
  IN (SELECT value FROM json_each(:ownerIdsJson))
ORDER BY record.revision, record.id;
