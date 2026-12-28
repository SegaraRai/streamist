SELECT change.seq, change.id, record.type, record.deleted,
  (SELECT COUNT(*) FROM playlist_entries AS entry WHERE entry.playlist_id = change.id) AS entries
FROM entity_changes AS change
LEFT JOIN records AS record ON record.id = change.id
WHERE change.seq > :after
ORDER BY change.seq
LIMIT :limit;
