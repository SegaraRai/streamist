SELECT DISTINCT json_extract(credit.value, '$.artistId') AS id
FROM
  trash,
  json_each(trash.snapshot, '$.entities') AS entity,
  json_each(entity.value, '$.credits') AS credit
WHERE trash.purge_at > :now;
