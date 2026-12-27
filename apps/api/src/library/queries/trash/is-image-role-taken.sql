SELECT 1 AS present
FROM images
WHERE COALESCE(album_id, artist_id, playlist_id) = :ownerId AND role = :role
LIMIT 1;
