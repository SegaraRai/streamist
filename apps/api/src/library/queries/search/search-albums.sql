WITH
  word AS MATERIALIZED (
    SELECT value ->> 0 AS letters, value ->> 1 AS readable FROM json_each(:wordsJson)
  ),
  included AS MATERIALIZED (
    SELECT value ->> 0 AS name, value ->> 1 AS tag_id FROM json_each(:includedJson)
  ),
  tagged AS (
    SELECT album_id AS id, tag_id FROM album_tags
  )
SELECT album.id, text.folded, text.letters
FROM seen_albums AS album CROSS JOIN library_texts AS text ON text.id = album.id
WHERE album.profile_id = :profileId
  -- Every match has these, so that the matcher sees few others.
  AND instr(text.folded, :symbols) > 0
  AND NOT EXISTS (
    SELECT 1 FROM word
    WHERE instr(text.letters, word.letters) = 0 AND NOT (word.readable AND text.readable)
  )
  -- A tag of each name that is asked for, and none of those that are not wanted. These do not depend
  -- on the row, so SQLite looks them up before it decides what the profile sees.
  AND (:includedNames = 0 OR album.id IN (
    SELECT tagged.id FROM included CROSS JOIN tagged ON tagged.tag_id = included.tag_id
    GROUP BY tagged.id HAVING COUNT(DISTINCT included.name) = :includedNames
  ))
  AND album.id NOT IN (
    SELECT id FROM tagged WHERE tag_id IN (SELECT value FROM json_each(:excludedJson))
  )
ORDER BY album.created_at DESC, album.id DESC;
