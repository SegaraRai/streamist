INSERT OR IGNORE INTO profile_visibility_rules(
  profile_id, subject_type, subject_id, effect, updated_at
)
SELECT profile_id, :subjectType, :subjectId, :effect, :updatedAt
FROM profiles
WHERE profile_id = :profileId;
