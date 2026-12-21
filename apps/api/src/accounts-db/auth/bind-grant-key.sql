UPDATE oauth_grants
SET dpop_jkt = :dpopJkt
WHERE family_id = :familyId AND dpop_jkt IS NULL;
