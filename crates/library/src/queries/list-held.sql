SELECT id FROM entity WHERE copy = :copy
  AND id NOT IN (SELECT id FROM hidden WHERE copy = :copy)
UNION ALL SELECT id FROM hidden WHERE copy = :copy AND value IS NOT NULL;
