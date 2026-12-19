INSERT OR IGNORE INTO profile_visibility_rules (
  profile_id,
  subject_type,
  subject_id,
  effect,
  updated_at
)
SELECT rule.profile_id, 'track', track.entity_id, rule.effect, :updatedAt
FROM profile_visibility_rules AS rule
JOIN entities AS track
  ON track.entity_type = 'track'
  AND track.deleted = 0
  AND json_extract(track.payload, '$.albumId') = rule.subject_id
WHERE rule.subject_type = 'album'
  AND rule.subject_id = :sourceAlbumId
  AND NOT EXISTS (
    SELECT 1
    FROM profile_visibility_rules AS target
    WHERE target.profile_id = rule.profile_id
      AND target.subject_type = 'album'
      AND target.subject_id = :targetAlbumId
      AND target.effect = rule.effect
  );
