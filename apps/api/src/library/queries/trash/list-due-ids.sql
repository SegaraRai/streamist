SELECT trash_id
FROM trash
WHERE purge_at <= :dueBy;
