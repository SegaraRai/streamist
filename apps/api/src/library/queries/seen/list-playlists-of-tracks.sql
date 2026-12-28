SELECT DISTINCT playlist.id
FROM playlist_entries AS entry JOIN seen_playlists AS playlist ON playlist.id = entry.playlist_id
WHERE entry.track_id IN (SELECT value FROM json_each(:idsJson)) AND playlist.profile_id = :profileId;
