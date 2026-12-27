SELECT image.id
FROM images AS image
JOIN source_files AS file ON file.id = image.source_file_id AND file.kind = 'image'
WHERE COALESCE(image.album_id, image.artist_id, image.playlist_id) = :ownerId
  AND image.id <> :imageId
  AND file.sha256 = :sha256
ORDER BY image.id
LIMIT 1;
