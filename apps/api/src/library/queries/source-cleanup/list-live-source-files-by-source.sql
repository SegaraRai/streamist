SELECT id AS source_file_id, kind, object_key, parent_source_file_id
FROM source_files
WHERE source_id = :sourceId;
