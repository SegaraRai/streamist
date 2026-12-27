SELECT item.job_id, item.item_id, item.filename AS item_filename, item.status, item.attempt,
       item.error_json, item.skipped_pictures, item.pending_cue_json, item.updated_at,
       source.id AS source_file_id, source.source_id, source.filename, source.kind,
       job.kind AS job_kind
FROM job_items AS item
JOIN jobs AS job ON job.job_id = item.job_id
LEFT JOIN source_files AS source ON source.id = item.source_file_id
WHERE item.job_id IN (SELECT value FROM json_each(:jobIdsJson))
ORDER BY item.job_id, item.item_id;
