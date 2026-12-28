INSERT INTO library_texts_state(singleton, version, cursor)
VALUES (1, :version, :cursor)
ON CONFLICT(singleton) DO UPDATE SET version = excluded.version, cursor = excluded.cursor;
