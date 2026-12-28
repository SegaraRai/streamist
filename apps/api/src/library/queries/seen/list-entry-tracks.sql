SELECT DISTINCT track.id
FROM playlist_entries AS entry JOIN seen_tracks AS track ON track.id = entry.track_id
WHERE entry.playlist_id IN (SELECT value FROM json_each(:idsJson)) AND track.profile_id = :profileId;
