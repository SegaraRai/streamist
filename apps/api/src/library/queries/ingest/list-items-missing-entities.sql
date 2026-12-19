SELECT DISTINCT e.item_id
FROM ingest_expectations AS e
JOIN job_items AS ji ON ji.item_id = e.item_id
JOIN jobs AS j ON j.job_id = ji.job_id
JOIN json_each(e.entities) AS expected
WHERE ji.status = 'succeeded'
  AND j.status IN ('succeeded', 'partially_succeeded')
  AND NOT EXISTS (
    SELECT 1
    FROM entities AS x
    WHERE x.entity_type = json_extract(expected.value, '$[0]')
      AND x.entity_id = json_extract(expected.value, '$[1]')
  );
