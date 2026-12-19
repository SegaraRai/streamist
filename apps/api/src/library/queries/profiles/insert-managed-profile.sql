INSERT INTO profiles (
  profile_id,
  name,
  kind,
  default_visibility,
  policy_revision,
  created_at,
  updated_at
)
VALUES (:profileId, :name, 'managed', :defaultVisibility, 0, :createdAt, :updatedAt);
