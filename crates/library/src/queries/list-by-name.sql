-- This predicate enables SQLite to use the index on named items.
SELECT id FROM item WHERE copy = :copy AND type = :type AND sort_key IS NOT NULL
ORDER BY sort_key, id LIMIT :limit OFFSET :offset;
