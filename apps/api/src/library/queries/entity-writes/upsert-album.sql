INSERT INTO albums(
  id, title, sort_title, title_language, description, release_date, release_precision, created_at
) VALUES (
  :id, :title, :sortTitle, :titleLanguage, :description, :releaseDate, :releasePrecision, :createdAt
)
ON CONFLICT(id) DO UPDATE SET
  title = excluded.title,
  sort_title = excluded.sort_title,
  title_language = excluded.title_language,
  description = excluded.description,
  release_date = excluded.release_date,
  release_precision = excluded.release_precision;
