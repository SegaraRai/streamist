SELECT artist.id, artist.name AS title, (
  SELECT json_group_array(alias.name) FROM artist_aliases AS alias WHERE alias.artist_id = artist.id
) AS aliases_json
FROM seen_artists AS artist
WHERE artist.profile_id = :profileId
ORDER BY artist.id;
