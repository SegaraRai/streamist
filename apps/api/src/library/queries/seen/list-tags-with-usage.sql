SELECT tag.id, tag.name,
  (
    SELECT COUNT(*) FROM album_tags AS tagged JOIN seen_albums AS album ON album.id = tagged.album_id
    WHERE tagged.tag_id = tag.id AND album.profile_id = :profileId
  ) AS albums,
  (
    SELECT COUNT(*) FROM track_tags AS tagged JOIN seen_tracks AS track ON track.id = tagged.track_id
    WHERE tagged.tag_id = tag.id AND track.profile_id = :profileId
  ) AS tracks
FROM seen_tags AS tag
WHERE tag.profile_id = :profileId
ORDER BY tag.id;
