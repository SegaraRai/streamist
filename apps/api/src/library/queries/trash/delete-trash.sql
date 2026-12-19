DELETE FROM trash
WHERE trash_id = :trashId
RETURNING trash_id;
