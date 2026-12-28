-- With `entriesOf`, only that playlist gets its entries. A CASE around them would hide from Reylo that
-- they are JSON.
SELECT playlist.id, playlist.title, playlist.description,
  (SELECT json_group_array(json_object('id', entry.id, 'trackId', entry.track_id))
    FROM (
      SELECT id, track_id FROM playlist_entries
      WHERE playlist_id = playlist.id
        AND (:entriesOf::nullable(text) IS NULL OR playlist_id = :entriesOf::nullable(text))
      ORDER BY position
    ) AS entry
  ) AS entries_json,
  playlist.created_at
FROM playlists AS playlist
WHERE playlist.id IN (SELECT value FROM json_each(:idsJson));
