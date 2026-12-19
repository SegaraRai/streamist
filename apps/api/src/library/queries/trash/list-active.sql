SELECT trash_id, kind, name, track_count, image_count, byte_size, deleted_at, purge_at
FROM trash
WHERE purge_at > :now
ORDER BY deleted_at DESC, trash_id DESC;
