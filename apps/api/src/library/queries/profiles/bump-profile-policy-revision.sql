UPDATE profiles
SET policy_revision = policy_revision + 1, updated_at = :updatedAt
WHERE profile_id = :profileId;
