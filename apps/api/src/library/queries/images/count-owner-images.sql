SELECT COUNT(*) AS count
FROM images
WHERE COALESCE(album_id, artist_id, playlist_id) = :ownerId;
