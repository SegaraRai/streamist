SELECT album.id, album.title, album.sort_title, album.release_date, album.release_precision,
  album.created_at,
  (
    SELECT COALESCE(artist.sort_name, artist.name)
    FROM album_credits AS credit JOIN artists AS artist ON artist.id = credit.artist_id
    WHERE credit.album_id = album.id AND credit.role = 'primary'
    ORDER BY credit.position LIMIT 1
  ) AS artist
FROM seen_albums AS seen JOIN albums AS album ON album.id = seen.id
WHERE seen.profile_id = :profileId;
