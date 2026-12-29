/**
 * SQL views defining per-profile library visibility, with one row per visible (profile_id, entity)
 * pair. Queries filter by `profile_id`; the owner has full access.
 *
 * Visibility precedence matches `projectProfileVisibility`: track rule, then album rule, then tag
 * rules (exclusions take precedence), then the profile default. Other entities are visible if
 * linked to a visible track, except playlists which have independent rules.
 *
 * Because SQLite validates views when referenced tables are renamed or columns dropped, migrations
 * that do so must drop and recreate these views.
 */
export const SEEN_VIEWS_MIGRATION = `
  CREATE VIEW seen_tracks AS
  SELECT profile.profile_id, track.id, track.title, track.album_id, track.disc_number,
    track.track_number, track.created_at
  FROM profiles AS profile CROSS JOIN tracks AS track
  WHERE profile.kind = 'owner' OR COALESCE(
    (SELECT effect FROM profile_visibility_rules
      WHERE profile_id = profile.profile_id AND subject_type = 'track' AND subject_id = track.id),
    (SELECT effect FROM profile_visibility_rules
      WHERE profile_id = profile.profile_id AND subject_type = 'album'
        AND subject_id = track.album_id),
    -- 'exclude' sorts before 'include'.
    (SELECT MIN(effect) FROM (
      SELECT rule.effect FROM track_tags AS tagged
      JOIN profile_visibility_rules AS rule ON rule.profile_id = profile.profile_id
        AND rule.subject_type = 'tag' AND rule.subject_id = tagged.tag_id
      WHERE tagged.track_id = track.id
      UNION ALL
      SELECT rule.effect FROM album_tags AS tagged
      JOIN profile_visibility_rules AS rule ON rule.profile_id = profile.profile_id
        AND rule.subject_type = 'tag' AND rule.subject_id = tagged.tag_id
      WHERE tagged.album_id = track.album_id
    )),
    IIF(profile.default_visibility = 'visible', 'include', 'exclude')
  ) = 'include';

  CREATE VIEW seen_albums AS
  SELECT profile.profile_id, album.id, album.title, album.created_at
  FROM profiles AS profile CROSS JOIN albums AS album
  WHERE profile.kind = 'owner' OR EXISTS (
    SELECT 1 FROM seen_tracks AS track
    WHERE track.profile_id = profile.profile_id AND track.album_id = album.id
  );

  CREATE VIEW seen_artists AS
  SELECT profile.profile_id, artist.id, artist.name
  FROM profiles AS profile CROSS JOIN artists AS artist
  WHERE profile.kind = 'owner'
    OR EXISTS (
      SELECT 1 FROM track_credits AS credit JOIN seen_tracks AS track ON track.id = credit.track_id
      WHERE credit.artist_id = artist.id AND track.profile_id = profile.profile_id
    )
    OR EXISTS (
      SELECT 1 FROM album_credits AS credit JOIN seen_albums AS album ON album.id = credit.album_id
      WHERE credit.artist_id = artist.id AND album.profile_id = profile.profile_id
    );

  CREATE VIEW seen_tags AS
  SELECT profile.profile_id, tag.id, tag.name
  FROM profiles AS profile CROSS JOIN tags AS tag
  WHERE profile.kind = 'owner'
    OR EXISTS (
      SELECT 1 FROM track_tags AS tagged JOIN seen_tracks AS track ON track.id = tagged.track_id
      WHERE tagged.tag_id = tag.id AND track.profile_id = profile.profile_id
    )
    OR EXISTS (
      SELECT 1 FROM album_tags AS tagged JOIN seen_albums AS album ON album.id = tagged.album_id
      WHERE tagged.tag_id = tag.id AND album.profile_id = profile.profile_id
    );

  CREATE VIEW seen_playlists AS
  SELECT profile.profile_id, playlist.id, playlist.title
  FROM profiles AS profile CROSS JOIN playlists AS playlist
  WHERE profile.kind = 'owner' OR COALESCE(
    (SELECT effect FROM profile_visibility_rules
      WHERE profile_id = profile.profile_id AND subject_type = 'playlist'
        AND subject_id = playlist.id),
    IIF(profile.default_visibility = 'visible', 'include', 'exclude')
  ) = 'include';

  -- Entities queried by type alone. Durable Object SQLite limits UNION to 5 SELECTs.
  CREATE VIEW seen_entities AS
  SELECT profile_id, type, id FROM (
    SELECT profile_id, 'album' AS type, id FROM seen_albums
    UNION ALL SELECT profile_id, 'artist', id FROM seen_artists
    UNION ALL SELECT profile_id, 'playlist', id FROM seen_playlists
    UNION ALL SELECT profile_id, 'tag', id FROM seen_tags
    UNION ALL SELECT profile_id, 'track', id FROM seen_tracks
  )
  UNION ALL
  SELECT profile.profile_id, 'image', image.id
  FROM profiles AS profile CROSS JOIN images AS image
  WHERE profile.kind = 'owner' OR CASE
    WHEN image.album_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM seen_albums WHERE profile_id = profile.profile_id AND id = image.album_id
    )
    WHEN image.artist_id IS NOT NULL THEN EXISTS (
      SELECT 1 FROM seen_artists WHERE profile_id = profile.profile_id AND id = image.artist_id
    )
    ELSE EXISTS (
      SELECT 1 FROM seen_playlists WHERE profile_id = profile.profile_id AND id = image.playlist_id
    )
  END
  UNION ALL
  SELECT profile.profile_id, 'attachment', attachment.id
  FROM profiles AS profile CROSS JOIN attachments AS attachment
  WHERE profile.kind = 'owner' OR EXISTS (
    SELECT 1 FROM seen_albums WHERE profile_id = profile.profile_id AND id = attachment.album_id
  )`;
