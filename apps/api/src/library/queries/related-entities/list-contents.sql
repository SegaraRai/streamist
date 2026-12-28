-- These entities with the tracks of albums, artists and playlists, and the albums of tracks.
WITH
  asked AS MATERIALIZED (
    SELECT CAST(value AS TEXT) AS id FROM json_each(:idsJson) WHERE value IS NOT NULL
  ),
  listed_tracks AS MATERIALIZED (
    SELECT id FROM tracks WHERE id IN (SELECT id FROM asked)
    UNION SELECT id FROM tracks WHERE album_id IN (SELECT id FROM asked)
    UNION SELECT track_id FROM track_credits WHERE artist_id IN (SELECT id FROM asked)
    UNION SELECT track_id FROM playlist_entries WHERE playlist_id IN (SELECT id FROM asked)
  )
SELECT id FROM asked
UNION SELECT id FROM listed_tracks
UNION SELECT album_id AS id FROM tracks WHERE id IN (SELECT id FROM listed_tracks);
