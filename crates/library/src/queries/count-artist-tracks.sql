-- An artist has at most one credit row per entity, but tracks also inherit credits from their album.
-- @type performed u32
-- @type credited u32
SELECT COUNT(*) FILTER (WHERE performs) AS performed, COUNT(*) AS credited FROM (
  SELECT MAX(performs) AS performs FROM (
    SELECT item.n AS n, credit.performs AS performs
    FROM credit CROSS JOIN item ON item.n = credit.owner
    WHERE credit.copy = :copy AND credit.artist = :artist AND item.type = 'track'
    UNION ALL
    SELECT track.n, credit.performs
    FROM credit CROSS JOIN item AS album ON album.n = credit.owner
    CROSS JOIN item AS track
      ON track.copy = :copy AND track.type = 'track' AND track.owner = album.id
    WHERE credit.copy = :copy AND credit.artist = :artist AND album.type = 'album'
  ) GROUP BY n
);
