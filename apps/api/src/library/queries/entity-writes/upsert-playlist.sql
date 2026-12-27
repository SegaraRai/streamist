INSERT INTO playlists(
  id, title, description, created_at
) VALUES (
  :id, :title, :description, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  title = excluded.title,
  description = excluded.description;
