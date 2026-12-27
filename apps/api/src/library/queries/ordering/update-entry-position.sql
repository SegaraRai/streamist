UPDATE playlist_entries
SET position = :position
WHERE playlist_id = :playlistId AND id = :entryId;
