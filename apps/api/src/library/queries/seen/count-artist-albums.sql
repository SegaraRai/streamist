-- Of how many albums artists are a primary artist. IDs of other entities are left out.
SELECT artist.id,
  (
    SELECT COUNT(DISTINCT album.id)
    FROM album_credits AS credit JOIN seen_albums AS album ON album.id = credit.album_id
    WHERE credit.artist_id = artist.id AND album.profile_id = :profileId AND credit.role = 'primary'
  ) AS count
FROM json_each(:idsJson) AS asked JOIN artists AS artist ON artist.id = asked.value;
