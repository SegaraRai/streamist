SELECT i.job_id, i.payload AS item_payload, i.status, i.attempt,
       source.source_file_id, source.source_id, source.filename, source.kind,
       json_extract(job.payload, '$.kind') AS job_kind
FROM job_items AS i
LEFT JOIN jobs AS job ON job.job_id = i.job_id
LEFT JOIN entities AS source_entity
  ON source_entity.entity_type = 'sourceFile'
 AND source_entity.entity_id = json_extract(i.payload, '$.sourceFileId')
 AND source_entity.deleted = 0
LEFT JOIN source_files AS source
  ON source.source_file_id = source_entity.entity_id
WHERE i.job_id IN (SELECT value FROM json_each(:jobIdsJson))
ORDER BY i.job_id, i.item_id;
