-- How many tracks artists perform, and how many credit them in any role.
SELECT artist.id,
  (
    SELECT COUNT(*) FROM (
      SELECT track.id
      FROM track_credits AS credit JOIN seen_tracks AS track ON track.id = credit.track_id
      WHERE credit.artist_id = artist.id AND track.profile_id = :profileId
        AND credit.role IN (SELECT value FROM json_each(:performingRolesJson))
      UNION
      SELECT track.id
      FROM album_credits AS credit JOIN seen_tracks AS track ON track.album_id = credit.album_id
      WHERE credit.artist_id = artist.id AND track.profile_id = :profileId
        AND credit.role = 'primary'
    )
  ) AS performed,
  (
    SELECT COUNT(*) FROM (
      SELECT track.id
      FROM track_credits AS credit JOIN seen_tracks AS track ON track.id = credit.track_id
      WHERE credit.artist_id = artist.id AND track.profile_id = :profileId
      UNION
      SELECT track.id
      FROM album_credits AS credit JOIN seen_tracks AS track ON track.album_id = credit.album_id
      WHERE credit.artist_id = artist.id AND track.profile_id = :profileId
    )
  ) AS credited
FROM json_each(:idsJson) AS asked JOIN artists AS artist ON artist.id = asked.value;
