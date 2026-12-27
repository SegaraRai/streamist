INSERT INTO albums(
  id, title, sort_title, language, description, release_date, release_precision, created_at
) VALUES (
  :id, :title, :sortTitle, :language, :description, :releaseDate, :releasePrecision, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  title = excluded.title,
  sort_title = excluded.sort_title,
  language = excluded.language,
  description = excluded.description,
  release_date = excluded.release_date,
  release_precision = excluded.release_precision;
