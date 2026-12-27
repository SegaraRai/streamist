INSERT INTO tags(
  id, name, created_at
) VALUES (
  :id, :name, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name;
