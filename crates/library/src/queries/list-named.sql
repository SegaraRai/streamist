SELECT credit.artist AS id FROM json_each(:ids) AS asked CROSS JOIN item ON item.n =
  (SELECT n FROM entity WHERE copy = :copy AND id = asked.value)
CROSS JOIN credit ON credit.owner = item.n
UNION
SELECT tagged.tag FROM json_each(:ids) AS asked CROSS JOIN tagged ON tagged.owner =
  (SELECT n FROM entity WHERE copy = :copy AND id = asked.value);
