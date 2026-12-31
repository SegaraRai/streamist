SELECT album.id, album.title, album.sort_title, album.title_language, album.description,
  album.release_date, album.release_precision,
  (SELECT json_group_array(json_object(
      'discNumber', disc.disc_number, 'title', disc.title, 'catalog', disc.catalog
    ))
    FROM (SELECT * FROM album_discs WHERE album_id = album.id ORDER BY position) AS disc
  ) AS discs_json,
  (SELECT json_group_array(json_object(
      'artistId', credit.artist_id, 'role', credit.role, 'creditedAs', credit.credited_as,
      'leadingJoin', credit.leading_join, 'roleLabel', credit.role_label
    ))
    FROM (SELECT * FROM album_credits WHERE album_id = album.id ORDER BY position) AS credit
  ) AS credits_json,
  (SELECT json_group_array(tagging.tag_id)
    FROM (SELECT tag_id FROM album_tags WHERE album_id = album.id ORDER BY position) AS tagging
  ) AS tag_ids_json,
  album.created_at
FROM albums AS album
WHERE album.id IN (SELECT value FROM json_each(:idsJson));
