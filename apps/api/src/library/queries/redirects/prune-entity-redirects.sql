DELETE FROM entity_redirects
WHERE (entity_type, source_id) IN (
  SELECT entity_type, source_id
  FROM entity_redirects
  ORDER BY created_at DESC, source_id DESC
  LIMIT -1 OFFSET :limit
);
