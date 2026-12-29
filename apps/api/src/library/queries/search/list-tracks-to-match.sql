WITH
  included AS MATERIALIZED (
    SELECT value ->> 0 AS name, value ->> 1 AS tag_id FROM json_each(:includedJson)
  ),
  tagged AS (
    SELECT track_id AS id, tag_id FROM track_tags
    UNION ALL
    SELECT track.id, on_album.tag_id
    FROM album_tags AS on_album JOIN tracks AS track ON track.album_id = on_album.album_id
  )
SELECT track.id, track.title, (
  SELECT json_group_array(name) FROM (
    SELECT credit.credited_as AS name FROM track_credits AS credit
    WHERE credit.track_id = track.id AND credit.credited_as IS NOT NULL
    UNION ALL
    SELECT artist.name
    FROM track_credits AS credit JOIN artists AS artist ON artist.id = credit.artist_id
    WHERE credit.track_id = track.id
    UNION ALL
    SELECT alias.name
    FROM track_credits AS credit JOIN artist_aliases AS alias ON alias.artist_id = credit.artist_id
    WHERE credit.track_id = track.id
  )
) AS names_json
FROM seen_tracks AS track CROSS JOIN library_texts AS text ON text.id = track.id
WHERE track.profile_id = :profileId
  -- Text folding is lossy (only merges distinct strings), so this prefilter never drops valid matches.
  AND instr(text.folded, :folded) > 0
  -- Require every included tag and exclude every excluded tag. These subqueries are uncorrelated, so
  -- SQLite evaluates them before checking profile visibility.
  AND (:includedNames = 0 OR track.id IN (
    SELECT tagged.id FROM included CROSS JOIN tagged ON tagged.tag_id = included.tag_id
    GROUP BY tagged.id HAVING COUNT(DISTINCT included.name) = :includedNames
  ))
  AND track.id NOT IN (
    SELECT id FROM tagged WHERE tag_id IN (SELECT value FROM json_each(:excludedJson))
  )
ORDER BY track.album_id, track.disc_number, track.track_number, track.id;
