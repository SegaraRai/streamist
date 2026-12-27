INSERT INTO track_credits(track_id, position, artist_id, role, credited_as, leading_join, role_label)
SELECT :ownerId, item.key, item.value ->> 'artistId', item.value ->> 'role',
  item.value ->> 'creditedAs', item.value ->> 'leadingJoin', item.value ->> 'roleLabel'
FROM json_each(:creditsJson) AS item;
