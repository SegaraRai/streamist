SELECT profile_id, subject_type, subject_id, effect
FROM profile_visibility_rules
WHERE profile_id = :profileId
ORDER BY subject_type, subject_id;
