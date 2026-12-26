SELECT CAST(json_extract(payload, '$.sourceFileId') AS TEXT) AS id
FROM entities
WHERE entity_type = 'attachment' AND entity_id = :attachmentId;
