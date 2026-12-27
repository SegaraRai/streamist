SELECT position
FROM playlist_entries
WHERE playlist_id = :playlistId AND id = :entryId;
