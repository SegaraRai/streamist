SELECT artist.id, artist.name,
  (SELECT json_group_array(alias.name) FROM artist_aliases AS alias
    WHERE alias.artist_id = artist.id) AS aliases
FROM artists AS artist;
