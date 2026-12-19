UPDATE users
SET display_name = :displayName, locale = :locale, updated_at = :updatedAt
WHERE id = :userId;
