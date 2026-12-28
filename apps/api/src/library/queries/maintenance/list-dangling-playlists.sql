SELECT playlist_id AS id, COUNT(*) AS entries
FROM playlist_entries
WHERE NOT EXISTS (SELECT 1 FROM tracks WHERE tracks.id = playlist_entries.track_id)
GROUP BY playlist_id;
