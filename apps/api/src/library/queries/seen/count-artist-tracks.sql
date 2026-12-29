-- Counts tracks performed by each artist and tracks crediting them in any role (directly or via
-- their album). Artists with zero tracks are omitted.
SELECT artist_id AS id, COUNT(*) FILTER (WHERE performs) AS performed, COUNT(*) AS credited
FROM (
  SELECT work.artist_id, MAX(work.performs) AS performs
  FROM (
    SELECT credit.artist_id, credit.track_id AS id,
      credit.role IN (SELECT value FROM json_each(:performingRolesJson)) AS performs
    FROM json_each(:idsJson) AS asked JOIN track_credits AS credit ON credit.artist_id = asked.value
    UNION ALL
    SELECT credit.artist_id, made.id, credit.role = 'primary' AS performs
    FROM json_each(:idsJson) AS asked
    JOIN album_credits AS credit ON credit.artist_id = asked.value
    JOIN tracks AS made ON made.album_id = credit.album_id
  ) AS work
  JOIN seen_tracks AS track ON track.id = work.id
  WHERE track.profile_id = :profileId
  GROUP BY work.artist_id, work.id
)
GROUP BY artist_id;
