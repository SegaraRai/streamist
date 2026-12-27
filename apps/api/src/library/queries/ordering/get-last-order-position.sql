SELECT position
FROM playlist_entries
WHERE playlist_id = :playlistId
  AND id <> :movedEntryId
ORDER BY position DESC
LIMIT 1;
