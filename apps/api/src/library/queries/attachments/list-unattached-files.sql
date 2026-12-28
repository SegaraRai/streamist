-- The album that most tracks of the import went to, or else most images.
SELECT file.id, file.filename,
  COALESCE(
    (
      SELECT track.album_id
      FROM source_files AS made
      JOIN tracks AS track ON track.source_file_id = made.id
      WHERE made.source_id = file.source_id
      GROUP BY track.album_id
      ORDER BY COUNT(*) DESC, track.album_id
      LIMIT 1
    ),
    (
      SELECT image.album_id
      FROM source_files AS made
      JOIN images AS image ON image.source_file_id = made.id
      WHERE made.source_id = file.source_id AND image.album_id IS NOT NULL
      GROUP BY image.album_id
      ORDER BY COUNT(*) DESC, image.album_id
      LIMIT 1
    )
  ) AS album_id
FROM source_files AS file
WHERE file.kind = 'supplemental'
  AND NOT EXISTS (SELECT 1 FROM attachments WHERE attachments.source_file_id = file.id);
