UPDATE library_state
SET revision = revision + 1, updated_at = :now
WHERE singleton = 1;
