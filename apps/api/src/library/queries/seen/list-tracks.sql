SELECT track.id FROM seen_tracks AS track WHERE track.profile_id = :profileId
ORDER BY track.album_id, track.disc_number, track.track_number, track.id LIMIT :limit OFFSET :offset;
