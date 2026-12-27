SELECT artist.id
FROM artists AS artist
WHERE artist.id IN (SELECT value FROM json_each(:artistIds))
  AND artist.description = ''
  AND artist.sort_name IS NULL
  AND (
    artist.id IN (SELECT value FROM json_each(:losingAliasIds))
    OR NOT EXISTS (SELECT 1 FROM artist_aliases AS alias WHERE alias.artist_id = artist.id)
  )
  AND NOT EXISTS (
    SELECT 1 FROM album_credits AS credit
    WHERE credit.artist_id = artist.id
      AND credit.album_id NOT IN (SELECT value FROM json_each(:ignoredOwnerIds))
  )
  AND NOT EXISTS (
    SELECT 1 FROM track_credits AS credit
    WHERE credit.artist_id = artist.id
      AND credit.track_id NOT IN (SELECT value FROM json_each(:ignoredOwnerIds))
  )
  AND NOT EXISTS (SELECT 1 FROM images AS image WHERE image.artist_id = artist.id);
