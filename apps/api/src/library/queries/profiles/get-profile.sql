SELECT profile_id, name, kind, default_visibility, policy_revision, created_at, updated_at
FROM profiles
WHERE profile_id = :profileId;
