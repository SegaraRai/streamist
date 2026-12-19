INSERT INTO profiles (
  profile_id,
  name,
  kind,
  default_visibility,
  policy_revision,
  created_at,
  updated_at
)
VALUES (:profileId, :name, 'owner', 'visible', 0, :createdAt, :updatedAt);
