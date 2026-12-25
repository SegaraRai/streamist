UPDATE oauth_access_tokens
SET scope = :scope
WHERE family_id = :familyId AND user_id = :userId AND revoked_at IS NULL;
