SELECT album.id, (
  SELECT COUNT(*) FROM seen_tracks AS track
  WHERE track.profile_id = :profileId AND track.album_id = album.id
) AS count
FROM json_each(:idsJson) AS asked JOIN albums AS album ON album.id = asked.value;
