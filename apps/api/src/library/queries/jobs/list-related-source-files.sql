SELECT source.id AS source_file_id, source.source_id, source.filename, source.kind, record.updated_at
FROM source_files AS source
JOIN records AS record ON record.id = source.id
WHERE source.parent_source_file_id IS NULL
  AND source.source_id IN (SELECT value FROM json_each(:sourceIdsJson))
ORDER BY record.updated_at, source.id;
