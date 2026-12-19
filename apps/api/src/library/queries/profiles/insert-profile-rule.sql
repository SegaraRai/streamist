INSERT INTO profile_visibility_rules (
  profile_id,
  subject_type,
  subject_id,
  effect,
  updated_at
)
VALUES (:profileId, :subjectType, :subjectId, :effect, :updatedAt);
