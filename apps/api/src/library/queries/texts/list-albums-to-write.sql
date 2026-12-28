SELECT album.id, album.title, album.sort_title, album.release_date,
  CAST((
    SELECT json_group_array(json_object(
      'artistId', artist_id, 'role', role, 'creditedAs', credited_as, 'leadingJoin', leading_join
    ))
    FROM (SELECT * FROM album_credits WHERE album_id = album.id ORDER BY position)
  ) AS TEXT) AS credits_json
FROM albums AS album
WHERE album.id IN (SELECT value FROM json_each(:idsJson));
