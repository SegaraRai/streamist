SELECT text.id FROM library_texts AS text JOIN seen_artists AS artist ON artist.id = text.id
WHERE text.type = 'artist' AND text.sort_key IS NOT NULL AND artist.profile_id = :profileId
ORDER BY text.sort_key, text.id LIMIT :limit OFFSET :offset;
