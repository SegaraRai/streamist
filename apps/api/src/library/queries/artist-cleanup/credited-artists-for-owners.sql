SELECT DISTINCT json_extract(credit.value, '$.artistId') AS id
FROM entities AS owner, json_each(owner.payload, '$.credits') AS credit
WHERE owner.entity_type IN ('album', 'track')
  AND owner.entity_id IN (SELECT value FROM json_each(:ownerIds));
