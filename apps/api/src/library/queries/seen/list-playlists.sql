SELECT text.id FROM library_texts AS text JOIN seen_playlists AS playlist ON playlist.id = text.id
WHERE text.type = 'playlist' AND text.sort_key IS NOT NULL AND playlist.profile_id = :profileId
ORDER BY text.sort_key, text.id LIMIT :limit OFFSET :offset;
