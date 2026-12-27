INSERT INTO sources(
  id, kind, filename, created_at
) VALUES (
  :id, :kind, :filename, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  kind = excluded.kind,
  filename = excluded.filename;
