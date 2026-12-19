SELECT DISTINCT entity_type, entity_id
FROM analysis_changes
WHERE revision > :revision;
