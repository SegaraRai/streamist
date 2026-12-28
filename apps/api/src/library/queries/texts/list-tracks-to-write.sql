SELECT track.id, track.title, track.sort_title, album.title AS album_title,
  CAST((
    SELECT json_group_array(json_object(
      'artistId', artist_id, 'role', role, 'creditedAs', credited_as, 'leadingJoin', leading_join
    ))
    FROM (SELECT * FROM track_credits WHERE track_id = track.id ORDER BY position)
  ) AS TEXT) AS credits_json
FROM tracks AS track
JOIN albums AS album ON album.id = track.album_id
WHERE track.id IN (SELECT value FROM json_each(:idsJson));
