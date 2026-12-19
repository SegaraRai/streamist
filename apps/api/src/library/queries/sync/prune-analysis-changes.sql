DELETE FROM analysis_changes
WHERE revision <= :oldest;
