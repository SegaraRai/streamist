SELECT trash_id, snapshot
FROM trash
WHERE trash_id <> :trashId AND purge_at > :now;
