SELECT artist.id, artist.name, artist.sort_name,
  CAST((SELECT json_group_array(name) FROM (SELECT name FROM artist_aliases WHERE artist_id = artist.id ORDER BY position)) AS TEXT) AS aliases_json
FROM artists AS artist
WHERE artist.id IN (SELECT value FROM json_each(:idsJson));
