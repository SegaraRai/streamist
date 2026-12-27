SELECT position
FROM playlist_entries
WHERE playlist_id = :playlistId
  AND id <> :movedEntryId
  AND position > :bound
ORDER BY position ASC
LIMIT 1;
