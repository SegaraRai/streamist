WITH
  word AS MATERIALIZED (
    SELECT value ->> 0 AS letters, value ->> 1 AS readable FROM json_each(:wordsJson)
  )
SELECT playlist.id, text.folded, text.letters
FROM library_texts AS text JOIN seen_playlists AS playlist ON playlist.id = text.id
WHERE text.type = 'playlist' AND playlist.profile_id = :profileId
  -- Prefilter candidates so the JS matcher inspects minimal non-matching rows. Every match must
  -- satisfy these conditions, or it would be lost here.
  AND instr(text.folded, :symbols) > 0
  AND NOT EXISTS (
    SELECT 1 FROM word
    WHERE instr(text.letters, word.letters) = 0 AND NOT (word.readable AND text.readable)
  )
ORDER BY text.sort_key, text.id;
