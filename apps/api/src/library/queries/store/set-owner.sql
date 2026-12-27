UPDATE library_state
SET owner_id = :ownerId
WHERE singleton = 1;
