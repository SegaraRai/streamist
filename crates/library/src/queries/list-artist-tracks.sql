SELECT item.id FROM item WHERE item.n IN (
  SELECT owner FROM credit WHERE copy = :copy AND artist = :artist
  UNION ALL
  SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
  CROSS JOIN item AS track
    ON track.copy = :copy AND track.type = 'track' AND track.owner = album.id
  WHERE credit.copy = :copy AND credit.artist = :artist AND album.type = 'album'
) AND item.type = 'track'
ORDER BY owner, disc, number, id LIMIT :limit OFFSET :offset;
