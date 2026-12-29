-- The same as in `entitiesWithContents` of `apps/api`.
-- @type id String
WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(:ids)),
  asked_items AS MATERIALIZED (
    SELECT item.* FROM asked CROSS JOIN entity ON entity.copy = :copy AND entity.id = asked.id
    CROSS JOIN item ON item.n = entity.n
  ),
  tracks AS MATERIALIZED (
    SELECT n, owner FROM asked_items WHERE type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS album
      CROSS JOIN item ON item.copy = :copy AND item.type = 'track' AND item.owner = album.id
      WHERE album.type = 'album'
    UNION SELECT item.n, item.owner FROM asked
      CROSS JOIN credit ON credit.copy = :copy AND credit.artist = asked.id
      CROSS JOIN item ON item.n = credit.owner WHERE item.type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS playlist
      CROSS JOIN entry ON entry.playlist = playlist.n
      CROSS JOIN entity ON entity.copy = :copy AND entity.id = entry.track
      CROSS JOIN item ON item.n = entity.n WHERE playlist.type = 'playlist'
  ),
  albums AS MATERIALIZED (
    SELECT id FROM asked_items WHERE type = 'album'
    UNION SELECT owner FROM tracks WHERE owner IS NOT NULL
  ),
  owners AS MATERIALIZED (SELECT id FROM asked UNION SELECT id FROM albums)
SELECT entity.id FROM tracks CROSS JOIN entity USING (n)
UNION SELECT id FROM albums
UNION SELECT credit.artist FROM tracks CROSS JOIN credit ON credit.owner = tracks.n
UNION SELECT credit.artist FROM albums
  CROSS JOIN entity ON entity.copy = :copy AND entity.id = albums.id
  CROSS JOIN credit ON credit.owner = entity.n
UNION SELECT item.id FROM owners
  CROSS JOIN item ON item.copy = :copy AND item.type = 'image' AND item.owner = owners.id
UNION SELECT item.id FROM albums
  CROSS JOIN item ON item.copy = :copy AND item.type = 'attachment' AND item.owner = albums.id;
