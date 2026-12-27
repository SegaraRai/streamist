INSERT INTO artists(
  id, name, sort_name, language, description, created_at
) VALUES (
  :id, :name, :sortName, :language, :description, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  sort_name = excluded.sort_name,
  language = excluded.language,
  description = excluded.description;
