SELECT id
FROM playlist_entries
WHERE playlist_id = :playlistId
ORDER BY position;
