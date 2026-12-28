WITH
  word AS MATERIALIZED (
    SELECT value ->> 0 AS letters, value ->> 1 AS readable FROM json_each(:wordsJson)
  ),
  included AS MATERIALIZED (
    SELECT value ->> 0 AS name, value ->> 1 AS tag_id FROM json_each(:includedJson)
  ),
  tagged AS (
    SELECT track_id AS id, tag_id FROM track_tags
    UNION ALL
    SELECT track.id, on_album.tag_id
    FROM album_tags AS on_album JOIN tracks AS track ON track.album_id = on_album.album_id
  )
SELECT track.id, text.folded, text.letters
FROM seen_tracks AS track CROSS JOIN library_texts AS text ON text.id = track.id
WHERE track.profile_id = :profileId
  -- Every match has these, so that the matcher sees few others.
  AND instr(text.folded, :symbols) > 0
  AND NOT EXISTS (
    SELECT 1 FROM word
    WHERE instr(text.letters, word.letters) = 0 AND NOT (word.readable AND text.readable)
  )
  -- A tag of each name that is asked for, and none of those that are not wanted. These do not depend
  -- on the row, so SQLite looks them up before it decides what the profile sees.
  AND (:includedNames = 0 OR track.id IN (
    SELECT tagged.id FROM included CROSS JOIN tagged ON tagged.tag_id = included.tag_id
    GROUP BY tagged.id HAVING COUNT(DISTINCT included.name) = :includedNames
  ))
  AND track.id NOT IN (
    SELECT id FROM tagged WHERE tag_id IN (SELECT value FROM json_each(:excludedJson))
  )
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
