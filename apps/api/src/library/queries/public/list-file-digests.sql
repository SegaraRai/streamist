SELECT image.id, source.sha256, source.crc32
FROM images AS image
JOIN source_files AS source ON source.id = image.source_file_id
WHERE image.id IN (SELECT value FROM json_each(:idsJson))
UNION ALL
SELECT attachment.id, source.sha256, source.crc32
FROM attachments AS attachment
JOIN source_files AS source ON source.id = attachment.source_file_id
WHERE attachment.id IN (SELECT value FROM json_each(:idsJson));
