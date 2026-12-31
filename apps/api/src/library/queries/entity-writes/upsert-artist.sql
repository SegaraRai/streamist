INSERT INTO artists(
  id, name, sort_name, name_language, description, created_at
) VALUES (
  :id, :name, :sortName, :nameLanguage, :description, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  sort_name = excluded.sort_name,
  name_language = excluded.name_language,
  description = excluded.description;
