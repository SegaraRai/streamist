INSERT OR IGNORE INTO hidden (copy, id, value)
VALUES (:copy, :id, (SELECT value FROM entity WHERE copy = :copy AND id = :id));
