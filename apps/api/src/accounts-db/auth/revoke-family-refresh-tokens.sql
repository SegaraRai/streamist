UPDATE oauth_refresh_tokens
SET revoked_at = COALESCE(revoked_at, :now)
WHERE family_id = :familyId;
