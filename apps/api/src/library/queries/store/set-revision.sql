UPDATE library_state
SET revision = :revision, updated_at = :now
WHERE singleton = 1;
