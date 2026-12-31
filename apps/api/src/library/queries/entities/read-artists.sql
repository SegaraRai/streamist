SELECT artist.id, artist.name, artist.sort_name, artist.name_language, artist.description,
  (SELECT json_group_array(alias.name)
    FROM (SELECT name FROM artist_aliases WHERE artist_id = artist.id ORDER BY position) AS alias
  ) AS aliases_json,
  artist.created_at
FROM artists AS artist
WHERE artist.id IN (SELECT value FROM json_each(:idsJson));
