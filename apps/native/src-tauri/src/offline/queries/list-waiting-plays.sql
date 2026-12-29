-- Play IDs are time-ordered UUIDv7 strings.
SELECT play FROM play WHERE account = :account AND profile = :profile AND NOT open
ORDER BY id LIMIT :limit;
