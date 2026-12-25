-- The live token of a grant: tokens renewed from it copy its scope.
UPDATE oauth_refresh_tokens
SET scope = :scope
WHERE family_id = :familyId AND user_id = :userId
  AND revoked_at IS NULL AND replaced_by_hash IS NULL
RETURNING family_id;
