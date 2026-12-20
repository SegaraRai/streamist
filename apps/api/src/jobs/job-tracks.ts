export const trackSourceIndex = `
  CREATE INDEX IF NOT EXISTS tracks_by_source_file
  ON entities(json_extract(payload, '$.sourceFileId'))
  WHERE entity_type = 'track' AND deleted = 0
`;
