SELECT playlist.id, (
  SELECT COUNT(*)
  FROM playlist_entries AS entry JOIN seen_tracks AS track ON track.id = entry.track_id
  WHERE entry.playlist_id = playlist.id AND track.profile_id = :profileId
) AS count
FROM json_each(:idsJson) AS asked JOIN playlists AS playlist ON playlist.id = asked.value;
