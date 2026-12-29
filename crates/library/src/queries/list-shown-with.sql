-- Returns the given items along with any items that reference their names.
WITH changed AS MATERIALIZED (
  SELECT item.n, item.type, item.id FROM json_each(:changed) CROSS JOIN item ON item.n = value
)
SELECT n, type FROM changed WHERE type IN ('album', 'artist', 'playlist', 'track')
UNION
SELECT item.n, item.type FROM changed
CROSS JOIN credit ON credit.copy = :copy AND credit.artist = changed.id
CROSS JOIN item ON item.n = credit.owner WHERE changed.type = 'artist'
UNION
SELECT item.n, item.type FROM changed
CROSS JOIN item ON item.copy = :copy AND item.type = 'track' AND item.owner = changed.id
WHERE changed.type = 'album';
