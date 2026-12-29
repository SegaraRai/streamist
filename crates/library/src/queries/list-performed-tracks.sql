SELECT id FROM item WHERE copy = :copy AND type = 'track' AND owner IS NOT NULL
  AND item.n IN (
    SELECT owner FROM credit WHERE copy = :copy AND artist = :artist AND performs
    UNION ALL
    SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
    CROSS JOIN item AS track
      ON track.copy = :copy AND track.type = 'track' AND track.owner = album.id
    WHERE credit.copy = :copy AND credit.artist = :artist AND credit.performs
      AND album.type = 'album'
  ) AND unixepoch(created, 'subsec') <= unixepoch(:startedAt, 'subsec')
ORDER BY owner, disc, number, id;
