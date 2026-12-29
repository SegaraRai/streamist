DELETE FROM hidden WHERE copy = :copy RETURNING id, value;
