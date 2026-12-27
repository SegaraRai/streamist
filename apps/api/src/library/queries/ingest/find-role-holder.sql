SELECT image.id
FROM images AS image
WHERE COALESCE(image.album_id, image.artist_id, image.playlist_id) = :ownerId
  AND image.role = :role
  AND image.id <> :imageId;
