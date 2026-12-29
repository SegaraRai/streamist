WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(:ids)),
  owned AS MATERIALIZED (
    SELECT item.id FROM asked CROSS JOIN item
      ON item.copy = :copy AND item.type IN ('attachment', 'track') AND item.owner = asked.id
  )
SELECT id FROM owned
UNION SELECT item.id FROM asked CROSS JOIN tagged ON tagged.copy = :copy AND tagged.tag = asked.id
  CROSS JOIN item ON item.n = tagged.owner
UNION SELECT item.id FROM (SELECT id FROM asked UNION SELECT id FROM owned) AS listed
  CROSS JOIN entry ON entry.track = listed.id
  CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = :copy;
