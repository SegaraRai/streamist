-- @type :n Option<i64>
INSERT INTO entity (n, copy, id, value) VALUES (:n, :copy, :id, :value)
ON CONFLICT (n) DO UPDATE SET value = excluded.value RETURNING n;
