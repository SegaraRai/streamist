INSERT INTO library_texts(id, type, sort_key, folded, letters, readable)
VALUES (:id, :type, :sortKey, :folded, :letters, :readable)
ON CONFLICT(id) DO UPDATE SET
  sort_key = excluded.sort_key,
  folded = excluded.folded,
  letters = excluded.letters,
  readable = excluded.readable
WHERE sort_key IS NOT excluded.sort_key
  OR folded <> excluded.folded;
