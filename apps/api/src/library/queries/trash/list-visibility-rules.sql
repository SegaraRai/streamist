SELECT profile_id, effect
FROM profile_visibility_rules
WHERE subject_type = :subjectType AND subject_id = :subjectId;
