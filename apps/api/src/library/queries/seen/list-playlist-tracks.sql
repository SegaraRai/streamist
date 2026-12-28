SELECT track.id
FROM playlist_entries AS entry JOIN seen_tracks AS track ON track.id = entry.track_id
WHERE entry.playlist_id = :id AND track.profile_id = :profileId
ORDER BY entry.position LIMIT :limit OFFSET :offset;
